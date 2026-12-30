import path from 'path';
import test from 'tape';
import libmock from 'mock-require';
import { _ } from 'meteor/underscore';

const pendingAjaxCalls = [];
let currentLoginToken = null;
let canViewPrivate = false;

libmock('meteor/jquery', {
  $: {
    ajax(options) {
      pendingAjaxCalls.push(options);
    }
  }
});

libmock('meteor/accounts-base', {
  Accounts: {
    _storedLoginToken() {
      return currentLoginToken;
    }
  }
});

libmock('meteor/tracker', {
  Tracker: {
    nonreactive(fn) {
      return fn();
    }
  }
});

libmock('meteor/reactive-var', {
  ReactiveVar: function(initialValue) {
    let val = initialValue;
    this.get = function() {
      return val;
    };
    this.set = function(nextVal) {
      val = nextVal;
    };
  }
});

libmock('meteor/reactive-dict', {
  ReactiveDict: function() {
    const store = {};
    this.get = function(key) {
      return store[key];
    };
    this.set = function(key, val) {
      store[key] = val;
    };
  }
});

libmock('meteor/kadira:flow-router', {
  FlowRouter: {
    path(routeName, params) {
      return `/${routeName}/${params.userId}`;
    }
  }
});

const usersMock = {
  canViewPrivateDataOf() {
    return canViewPrivate;
  }
};
libmock('/db/users', usersMock);
libmock(path.resolve(__dirname, '../../db/users'), usersMock);

const helpersMock = {
  styledValidateTypeMarkHtml(validateType) {
    return `⟨${validateType}⟩`;
  }
};
libmock('/client/utils/helpers', helpersMock);
libmock(path.resolve(__dirname, '../../client/utils/helpers'), helpersMock);

function createFakeContainer() {
  const dataStore = {};
  let htmlContent = '';
  let textContent = '';

  return {
    data(key, ...rest) {
      if (rest.length === 0) {
        return dataStore[key];
      }
      dataStore[key] = rest[0];

      return this;
    },
    html(...rest) {
      if (rest.length === 0) {
        return htmlContent;
      }
      htmlContent = rest[0];

      return this;
    },
    text(...rest) {
      if (rest.length === 0) {
        return textContent;
      }
      textContent = rest[0];

      return this;
    }
  };
}

const htmlEscapeMap = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  '\'': '&#x27;',
  '`': '&#x60;'
};

test('populateUserLink stale async response protection and HTTP cache-busting test', function(t) {
  _.escape = function(str) {
    return String(str === null || str === undefined ? '' : str).replace(/[&<>"'`]/g, function(ch) {
      return htmlEscapeMap[ch];
    });
  };

  const {
    createUserInfoCacheController,
    populateUserLink,
    invalidateUserInfoCache,
    userInfoRequestOptions
  } = require('../../client/utils/populateUserLink');

  pendingAjaxCalls.length = 0;
  currentLoginToken = null;
  canViewPrivate = false;

  // 1. 失效前一般請求使用固定版本 v=3 且不含 _t
  const initialOptions = userInfoRequestOptions('user1');
  t.deepEqual(initialOptions.data, { id: 'user1', v: 3 }, 'initial request uses shared v=3 cacheable query');

  // 2. 啟動第一個（慢速）請求
  const $container = createFakeContainer();
  const firstPromise = populateUserLink($container, 'user1');
  t.equal(pendingAjaxCalls.length, 1, 'first AJAX request dispatched');
  const slowRequest = pendingAjaxCalls[0];

  // 3. 暱稱更新後觸發快取失效，_t 應包含頁面唯一 nonce 與遞增版本號（使同一分頁內可重用 60 秒瀏覽器快取，且不影響其他使用者）
  invalidateUserInfoCache('user1');
  const bustedOptions = userInfoRequestOptions('user1');
  t.ok(/^.+_0_1$/.test(bustedOptions.data._t), 'HTTP data version _t includes page session nonce and monotonic counter');
  t.equal(
    userInfoRequestOptions('user1').data._t,
    bustedOptions.data._t,
    'subsequent requests in the same tab reuse the same versioned _t URL so 60s public HTTP cache remains effective'
  );
  t.deepEqual(
    userInfoRequestOptions('untouchedUser').data,
    { id: 'untouchedUser', v: 3 },
    'other users continue using unbusted v=3 query'
  );

  // 3b. 模擬兩個獨立分頁（或重新載入頁面）各自從初始狀態 0 遞增至 1，其產生的快取版本參數 _t 絕不可碰撞
  const tabA = createUserInfoCacheController();
  const tabB = createUserInfoCacheController();
  t.deepEqual(tabA.userInfoRequestOptions('sharedUser').data, { id: 'sharedUser', v: 3 }, 'tab A starts unbusted');
  t.deepEqual(tabB.userInfoRequestOptions('sharedUser').data, { id: 'sharedUser', v: 3 }, 'tab B starts unbusted');

  tabA.invalidateUserInfoCache('sharedUser');
  tabB.invalidateUserInfoCache('sharedUser');
  const tabAToken = tabA.userInfoRequestOptions('sharedUser').data._t;
  const tabBToken = tabB.userInfoRequestOptions('sharedUser').data._t;
  t.ok(tabAToken && tabBToken, 'both independent tabs generate _t version tokens after invalidation');
  t.notEqual(tabAToken, tabBToken, 'independent tabs incrementing from 0 to 1 never collide on cached /userInfo URL');
  t.equal(tabA.userInfoRequestOptions('sharedUser').data._t, tabAToken, 'tab A token stays stable within tab A');
  t.equal(tabB.userInfoRequestOptions('sharedUser').data._t, tabBToken, 'tab B token stays stable within tab B');

  const secondPromise = populateUserLink($container, 'user1');
  t.equal(pendingAjaxCalls.length, 2, 'second AJAX request dispatched bypassing stale memory and HTTP cache');
  const fastRequest = pendingAjaxCalls[1];
  t.equal(fastRequest.data._t, bustedOptions.data._t, 'dispatched AJAX carries deterministic session-scoped _t parameter');

  // 4. 第二個新請求先返回，寫入「新暱稱」
  fastRequest.success({
    name: '新暱稱',
    status: 'registered',
    validateType: 'PTT'
  });

  secondPromise.then(function() {
    t.equal(
      $container.html(),
      '<a href="/accountInfo/user1">⟨PTT⟩新暱稱</a>',
      'new nickname rendered onto container'
    );

    // 5. 第一個舊請求較晚完成，不得覆蓋已顯示的新暱稱
    slowRequest.success({
      name: '舊暱稱',
      status: 'registered',
      validateType: 'PTT'
    });

    return firstPromise;
  }).then(function() {
    t.equal(
      $container.html(),
      '<a href="/accountInfo/user1">⟨PTT⟩新暱稱</a>',
      'late response from pre-invalidation request is discarded and does not overwrite new nickname'
    );

    // 6. 另一獨立容器若持有失效前發出的舊請求，在失效後返回同樣不得寫入過期名稱
    pendingAjaxCalls.length = 0;
    const $otherContainer = createFakeContainer();
    $otherContainer.html('初始內容');
    const staleOtherPromise = populateUserLink($otherContainer, 'user2');
    const staleOtherAjax = pendingAjaxCalls[0];

    invalidateUserInfoCache('user2');
    staleOtherAjax.success({
      name: '過期暱稱',
      status: 'registered',
      validateType: 'PTT'
    });

    return staleOtherPromise.then(function() {
      t.equal(
        $otherContainer.html(),
        '初始內容',
        'pre-invalidation response on separate container is also discarded via captured version check'
      );
      t.end();
    });
  }).catch(function(err) {
    t.end(err);
  });
});
