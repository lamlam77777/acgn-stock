import { WebApp } from 'meteor/webapp';
import url from 'url';
import querystring from 'querystring';

import { dbUserArchive } from '/db/dbUserArchive';
import { canViewPrivateDataOf } from '/db/users';
import { debug } from '/server/imports/utils/debug';
import { getViewerByLoginToken, maskUserName } from '/server/imports/utils/privacy';

// 以Ajax方式發布使用者資訊
// 一般請求回傳經雜湊處理的名稱；帶有 raw=1 與 X-Login-Token 的請求，
// 若請求者為本人或具有特定身份組，則回傳原始名稱且不允許快取。
WebApp.connectHandlers.use('/userInfo', (req, res) => {
  debug.log('connectHandlers userName');
  const { query } = url.parse(req.url);
  const { id: userId, raw } = querystring.parse(query);

  const userData = dbUserArchive.findOne(userId, {
    fields: {
      name: 1,
      status: 1,
      validateType: 1
    }
  });

  if (! userData) {
    res.statusCode = 404;
    res.end();

    return;
  }

  if (raw) {
    res.setHeader('Cache-Control', 'private, no-store');
    const viewer = getViewerByLoginToken(req.headers['x-login-token']);
    if (! canViewPrivateDataOf(viewer, userId)) {
      userData.name = maskUserName(userData.name, userData.validateType);
    }
  }
  else {
    userData.name = maskUserName(userData.name, userData.validateType);
    if (userData.status === 'registered') {
      res.setHeader('Cache-Control', 'public, max-age=604800');
    }
  }

  res.end(JSON.stringify(userData));
});
