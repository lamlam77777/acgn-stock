import { Accounts } from 'meteor/accounts-base';
import { resetDatabase } from 'meteor/xolvio:cleaner';
import expect from 'must';

import { dbUserArchive } from '/db/dbUserArchive';
import { editUserAbout } from '/server/methods/accounts/editUserAbout';
import { clearUserAbout } from '/server/methods/accuse/clearUserAbout';
import { handleUserInfoRequest } from '/server/http/userInfo';
import { pttUserFactory } from '/dev-utils/factories';

import '/server/startup/accountsOnCreateUserHook';

function invokeUserInfo(requestUrl, headers = {}) {
  const responseHeaders = {};
  let statusCode = 200;
  let rawBody = '';

  handleUserInfoRequest(
    {
      url: requestUrl,
      headers
    },
    {
      get statusCode() {
        return statusCode;
      },
      set statusCode(code) {
        statusCode = code;
      },
      setHeader(key, value) {
        responseHeaders[key.toLowerCase()] = value;
      },
      end(chunk = '') {
        rawBody = chunk;
      }
    }
  );

  return {
    statusCode,
    headers: responseHeaders,
    body: rawBody ? JSON.parse(rawBody) : null
  };
}

describe('HTTP /userInfo cache invalidation on nickname updates', function() {
  this.timeout(10000);

  let userId;
  let initialName;

  beforeEach(function() {
    resetDatabase();

    const builtUser = pttUserFactory.build();
    initialName = builtUser.profile.name;
    userId = Accounts.createUser(builtUser);
  });

  it('should invalidate ETag and serve updated nickname while preserving 60s public cache on versioned _t URLs', function() {
    // 1. 初始請求應回傳預設帳號名稱與 ETag
    const initialRes = invokeUserInfo(`/userInfo?id=${userId}&v=3`);
    expect(initialRes.statusCode).to.equal(200);
    expect(initialRes.body.name).to.equal(initialName);
    expect(initialRes.headers['cache-control']).to.equal('public, max-age=60');
    const initialEtag = initialRes.headers.etag;
    expect(initialEtag).to.be.a.string();

    // 未變更前帶入 If-None-Match（含反向代理 Weak ETag）應回傳 304
    const notModifiedRes = invokeUserInfo(`/userInfo?id=${userId}&v=3`, {
      'if-none-match': `W/${initialEtag}`
    });
    expect(notModifiedRes.statusCode).to.equal(304);

    // 2. 更新暱稱後，帶入新版本號 _t 的請求會避開舊網址快取，且新版本網址本身仍正常使用 60 秒短期公開快取
    editUserAbout(userId, {
      description: '',
      picture: null,
      nickname: '更新後暱稱'
    });

    const versionedRes = invokeUserInfo(`/userInfo?id=${userId}&v=3&_t=0_1`);
    expect(versionedRes.statusCode).to.equal(200);
    expect(versionedRes.body.name).to.equal('更新後暱稱');
    expect(versionedRes.headers['cache-control']).to.equal('public, max-age=60');

    const revalidatedRes = invokeUserInfo(`/userInfo?id=${userId}&v=3`, {
      'if-none-match': initialEtag
    });
    expect(revalidatedRes.statusCode).to.equal(200);
    expect(revalidatedRes.body.name).to.equal('更新後暱稱');
    expect(revalidatedRes.headers.etag).to.not.equal(initialEtag);

    // 3. 金管會清除個人資訊後，先前的暱稱 ETag 亦立即失效並恢復預設名稱
    const updatedEtag = revalidatedRes.headers.etag;
    const fscUser = {
      _id: 'fsc-admin',
      profile: { roles: ['fscMember'] }
    };
    clearUserAbout(fscUser, {
      userId,
      reason: '違規暱稱測試'
    });

    const afterClearRes = invokeUserInfo(`/userInfo?id=${userId}&v=3`, {
      'if-none-match': updatedEtag
    });
    expect(afterClearRes.statusCode).to.equal(200);
    expect(afterClearRes.body.name).to.equal(initialName);

    // 4. 處於 archived 狀態的封存帳號仍維持 no-cache
    dbUserArchive.update(userId, { $set: { status: 'archived' } });
    const archivedRes = invokeUserInfo(`/userInfo?id=${userId}&v=3&_t=0_2`);
    expect(archivedRes.statusCode).to.equal(200);
    expect(archivedRes.headers['cache-control']).to.equal('no-cache');
  });
});
