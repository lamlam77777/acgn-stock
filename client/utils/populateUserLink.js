import { $ } from 'meteor/jquery';
import { _ } from 'meteor/underscore';
import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';
import { Tracker } from 'meteor/tracker';
import { ReactiveVar } from 'meteor/reactive-var';
import { ReactiveDict } from 'meteor/reactive-dict';
import { FlowRouter } from 'meteor/kadira:flow-router';

import { canViewPrivateDataOf } from '/db/users';
import { styledValidateTypeMarkHtml } from '/client/utils/helpers';

const specialUserDisplayNameMap = {
  '!none': '無',
  '!system': '系統',
  '!FSC': '金管會'
};

const USER_INFO_MEMORY_CACHE_TTL_MS = 30000;
const userInfoCache = new Map();
const globalUserInfoCacheVersion = new ReactiveVar(0);
const perUserCacheVersionDict = new ReactiveDict();
const userHttpCacheBustMap = new Map();
let globalHttpCacheBustToken = '';
let nextBustCounter = 0;
let nextContainerRequestSeq = 0;

function generateCacheBustToken() {
  nextBustCounter += 1;

  return `${Date.now()}_${nextBustCounter}`;
}

function getGlobalCacheVersion() {
  return globalUserInfoCacheVersion.get();
}

function getUserCacheVersion(userId) {
  return perUserCacheVersionDict.get(userId) || 0;
}

function deleteUserEntriesFromMemoryCache(userId) {
  const prefix = `${userId}:`;
  Array.from(userInfoCache.keys()).forEach((key) => {
    if (key.indexOf(prefix) === 0) {
      userInfoCache.delete(key);
    }
  });
}

export function invalidateUserInfoCache(userId) {
  const bustToken = generateCacheBustToken();
  if (! userId) {
    userInfoCache.clear();
    userHttpCacheBustMap.clear();
    globalHttpCacheBustToken = bustToken;
    const nextGlobalVersion = Tracker.nonreactive(getGlobalCacheVersion) + 1;
    globalUserInfoCacheVersion.set(nextGlobalVersion);

    return;
  }

  deleteUserEntriesFromMemoryCache(userId);
  userHttpCacheBustMap.set(userId, bustToken);
  const currentVersion = Tracker.nonreactive(() => {
    return getUserCacheVersion(userId);
  });
  perUserCacheVersionDict.set(userId, currentVersion + 1);
}

// 產生 /userInfo 的 ajax 參數；本人或具有特定身份組者會帶上登入憑證以取得原始名稱
// v 參數用於避開舊版（未經雜湊處理或長效快取）的瀏覽器快取；_t 用於快取失效後穿透瀏覽器 HTTP 快取
export function userInfoRequestOptions(userId) {
  const data = { id: userId, v: 3 };
  const bustToken = userHttpCacheBustMap.get(userId) || globalHttpCacheBustToken;
  if (bustToken) {
    data._t = bustToken;
  }

  const options = {
    url: '/userInfo',
    data
  };

  const loginToken = Accounts._storedLoginToken();
  if (loginToken && canViewPrivateDataOf(Meteor.user(), userId)) {
    options.data.raw = 1;
    options.headers = { 'X-Login-Token': loginToken };
  }

  return options;
}

function fetchUserInfo(userId) {
  const requestOptions = userInfoRequestOptions(userId);
  const cacheKey = `${userId}:${requestOptions.data.raw ? 1 : 0}:${requestOptions.data._t || 0}`;
  const now = Date.now();
  const cached = userInfoCache.get(cacheKey);
  if (cached && cached.expireAt > now) {
    return cached.promise;
  }

  let currentPromise;
  const promise = new Promise((resolve, reject) => {
    $.ajax(Object.assign({}, requestOptions, {
      dataType: 'json',
      success: (result) => {
        resolve(result);
      },
      error: (xhr, status, err) => {
        const activeCached = userInfoCache.get(cacheKey);
        if (activeCached && activeCached.promise === currentPromise) {
          userInfoCache.delete(cacheKey);
        }
        reject(err);
      }
    }));
  });
  currentPromise = promise;

  userInfoCache.set(cacheKey, {
    promise,
    expireAt: now + USER_INFO_MEMORY_CACHE_TTL_MS
  });

  return promise;
}

export async function populateUserLink($container, userId) {
  nextContainerRequestSeq += 1;
  const requestSeq = nextContainerRequestSeq;
  $container.data('userLinkRequestSeq', requestSeq);

  const capturedGlobalVersion = getGlobalCacheVersion();

  if (! userId) {
    $container.text('（無資料）');

    return;
  }

  const specialUserDisplayName = specialUserDisplayNameMap[userId];
  if (specialUserDisplayName) {
    $container.text(specialUserDisplayName);

    return;
  }

  const capturedUserVersion = getUserCacheVersion(userId);

  const isStaleRequest = () => {
    if ($container.data('userLinkRequestSeq') !== requestSeq) {
      return true;
    }

    return Tracker.nonreactive(() => {
      return getGlobalCacheVersion() !== capturedGlobalVersion ||
        getUserCacheVersion(userId) !== capturedUserVersion;
    });
  };

  try {
    const { name: userName, status, validateType } = await fetchUserInfo(userId);
    if (isStaleRequest()) {
      return;
    }

    const userText = `${styledValidateTypeMarkHtml(validateType)}${_.escape(userName)}`.trim() || '???';
    const path = FlowRouter.path('accountInfo', { userId });

    if (status === 'registered') {
      $container.html(`<a href="${path}">${userText}</a>`);
    }
    else {
      $container.html(userText);
    }
  }
  catch (err) {
    if (isStaleRequest()) {
      return;
    }

    $container.text('???');
  }
}
