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
let localControllerInstanceSeq = 0;
let nextContainerRequestSeq = 0;

function generatePageSessionNonce() {
  localControllerInstanceSeq += 1;
  const seqPart = localControllerInstanceSeq.toString(36);
  const timePart = Date.now().toString(36);
  const webCrypto = typeof window !== 'undefined' ? window.crypto : null;
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    const randomWords = new Uint32Array(2);
    webCrypto.getRandomValues(randomWords);

    return `${timePart}${randomWords[0].toString(36)}${randomWords[1].toString(36)}s${seqPart}`;
  }
  const randA = Math.random().toString(36).slice(2, 10);
  const randB = Math.random().toString(36).slice(2, 10);

  return `${timePart}${randA}${randB}s${seqPart}`;
}

export function createUserInfoCacheController() {
  const pageSessionNonce = generatePageSessionNonce();
  const userInfoCache = new Map();
  const globalUserInfoCacheVersion = new ReactiveVar(0);
  const perUserCacheVersionDict = new ReactiveDict();
  let globalHttpDataVersion = 0;
  const userHttpDataVersionMap = new Map();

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

  function invalidateUserInfoCache(userId) {
    if (! userId) {
      userInfoCache.clear();
      userHttpDataVersionMap.clear();
      globalHttpDataVersion += 1;
      const nextGlobalVersion = Tracker.nonreactive(getGlobalCacheVersion) + 1;
      globalUserInfoCacheVersion.set(nextGlobalVersion);

      return;
    }

    deleteUserEntriesFromMemoryCache(userId);
    const nextDataVersion = (userHttpDataVersionMap.get(userId) || 0) + 1;
    userHttpDataVersionMap.set(userId, nextDataVersion);
    const currentVersion = Tracker.nonreactive(() => {
      return getUserCacheVersion(userId);
    });
    perUserCacheVersionDict.set(userId, currentVersion + 1);
  }

  // 產生 /userInfo 的 ajax 參數；本人或具有特定身份組者會帶上登入憑證以取得原始名稱
  // v 參數用於避開舊版快取；_t 包含每個頁面工作階段唯一的 nonce 與遞增版本號，避免跨分頁／重新整理產生相同快取網址碰撞，且同一分頁內仍可正常使用 60 秒公開快取
  function userInfoRequestOptions(userId) {
    const data = { id: userId, v: 3 };
    const userVersion = userHttpDataVersionMap.get(userId) || 0;
    if (globalHttpDataVersion > 0 || userVersion > 0) {
      data._t = `${pageSessionNonce}_${globalHttpDataVersion}_${userVersion}`;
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

  async function populateUserLink($container, userId) {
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

  return {
    pageSessionNonce,
    invalidateUserInfoCache,
    userInfoRequestOptions,
    populateUserLink
  };
}

const defaultCacheController = createUserInfoCacheController();

export const invalidateUserInfoCache = defaultCacheController.invalidateUserInfoCache;
export const userInfoRequestOptions = defaultCacheController.userInfoRequestOptions;
export const populateUserLink = defaultCacheController.populateUserLink;
