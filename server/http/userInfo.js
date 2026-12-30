import crypto from 'crypto';
import { WebApp } from 'meteor/webapp';
import url from 'url';
import querystring from 'querystring';

import { dbUserArchive } from '/db/dbUserArchive';
import { canViewPrivateDataOf } from '/db/users';
import { debug } from '/server/imports/utils/debug';
import { getViewerByLoginToken, maskUserName } from '/server/imports/utils/privacy';

function isEtagMatched(ifNoneMatchHeader, etag) {
  if (! ifNoneMatchHeader || typeof ifNoneMatchHeader !== 'string') {
    return false;
  }

  return ifNoneMatchHeader.split(',').some((token) => {
    const normalized = token.trim().replace(/^W\//, '');

    return normalized === '*' || normalized === etag;
  });
}

// 以Ajax方式發布使用者顯示資訊
// 若使用者已設定自訂暱稱，優先回傳自訂暱稱；否則一般請求回傳經雜湊處理的帳號名稱。
// 帶有 raw=1 與 X-Login-Token 的請求，若請求者為本人或具有特定身份組，未設暱稱時回傳原始帳號名稱且不允許公開快取。
// 前端在暱稱變更後會遞增網址版本參數 _t，新版本網址本身亦可正常享有 60 秒短期公開快取。
export function handleUserInfoRequest(req, res) {
  debug.log('connectHandlers userName');
  const { query } = url.parse(req.url);
  const { id: userId, raw } = querystring.parse(query);

  const userData = dbUserArchive.findOne(userId, {
    fields: {
      name: 1,
      nickname: 1,
      status: 1,
      validateType: 1
    }
  });

  if (! userData) {
    res.statusCode = 404;
    res.end();

    return;
  }

  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  let canViewRaw = false;
  if (raw) {
    res.setHeader('Cache-Control', 'private, no-store');
    const viewer = getViewerByLoginToken(req.headers['x-login-token']);
    canViewRaw = canViewPrivateDataOf(viewer, userId);
  }

  const fallbackName = canViewRaw
    ? userData.name
    : maskUserName(userData.name, userData.validateType);

  const responseData = {
    _id: userData._id,
    name: userData.nickname || fallbackName,
    status: userData.status,
    validateType: userData.validateType
  };

  const body = JSON.stringify(responseData);

  if (! raw) {
    const etag = `"${crypto.createHash('sha1').update(body).digest('hex').slice(0, 16)}"`;
    res.setHeader('ETag', etag);
    if (userData.status === 'registered') {
      res.setHeader('Cache-Control', 'public, max-age=60');
    }
    else {
      res.setHeader('Cache-Control', 'no-cache');
    }
    if (isEtagMatched(req.headers['if-none-match'], etag)) {
      res.statusCode = 304;
      res.end();

      return;
    }
  }

  res.end(body);
}

WebApp.connectHandlers.use('/userInfo', handleUserInfoRequest);
