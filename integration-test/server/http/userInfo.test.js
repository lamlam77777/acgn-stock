import { Accounts } from 'meteor/accounts-base';
import { resetDatabase } from 'meteor/xolvio:cleaner';
import expect from 'must';

import { editUserAbout } from '/server/methods/accounts/editUserAbout';
import { clearUserAbout } from '/server/methods/accuse/clearUserAbout';
import { handleUserInfoRequest } from '/server/http/userInfo';
import { pttUserFactory } from '/dev-utils/factories';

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

  it('should invalidate ETag and serve updated nickname on cache-busted or conditional requests', function() {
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

    // 2. 更新暱稱後，舊 ETag 不可再命中 304，且帶 _t 快取穿透參數的請求應回傳 no-cache 與最新暱稱
    editUserAbout(userId, {
      description: '',
      picture: null,
      nickname: '更新後暱稱'
    });

    const bustedRes = invokeUserInfo(`/userInfo?id=${userId}&v=3&_t=1700000000000_1`);
    expect(bustedRes.statusCode).to.equal(200);
    expect(bustedRes.body.name).to.equal('更新後暱稱');
    expect(bustedRes.headers['cache-control']).to.equal('no-cache');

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
  });
});
