import { $ } from 'meteor/jquery';
import { _ } from 'meteor/underscore';
import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';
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

export function invalidateUserInfoCache(userId) {
  if (! userId) {
    userInfoCache.clear();
    globalUserInfoCacheVersion.set(globalUserInfoCacheVersion.get() + 1);

    return;
  }

  userInfoCache.delete(`${userId}:0`);
  userInfoCache.delete(`${userId}:1`);
  const currentVersion = perUserCacheVersionDict.get(userId) || 0;
  perUserCacheVersionDict.set(userId, currentVersion + 1);
}

// 產生 /userInfo 的 ajax 參數；本人或具有特定身份組者會帶上登入憑證以取得原始名稱
// v 參數用於避開舊版（未經雜湊處理或長效快取）的瀏覽器快取
export function userInfoRequestOptions(userId) {
  const options = {
    url: '/userInfo',
    data: { id: userId, v: 3 }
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
  const cacheKey = `${userId}:${requestOptions.data.raw ? 1 : 0}`;
  const now = Date.now();
  const cached = userInfoCache.get(cacheKey);
  if (cached && cached.expireAt > now) {
    return cached.promise;
  }

  const promise = new Promise((resolve, reject) => {
    $.ajax({
      ...requestOptions,
      dataType: 'json',
      success: (result) => {
        resolve(result);
      },
      error: (xhr, status, err) => {
        userInfoCache.delete(cacheKey);
        reject(err);
      }
    });
  });

  userInfoCache.set(cacheKey, {
    promise,
    expireAt: now + USER_INFO_MEMORY_CACHE_TTL_MS
  });

  return promise;
}

export async function populateUserLink($container, userId) {
  const targetMarker = userId || '';
  $container.data('userLinkTargetId', targetMarker);
  globalUserInfoCacheVersion.get();

  if (! userId) {
    $container.text('（無資料）');

    return;
  }

  const specialUserDisplayName = specialUserDisplayNameMap[userId];
  if (specialUserDisplayName) {
    $container.text(specialUserDisplayName);

    return;
  }

  perUserCacheVersionDict.get(userId);

  try {
    const { name: userName, status, validateType } = await fetchUserInfo(userId);
    if ($container.data('userLinkTargetId') !== targetMarker) {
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
    if ($container.data('userLinkTargetId') !== targetMarker) {
      return;
    }

    $container.text('???');
  }
}
