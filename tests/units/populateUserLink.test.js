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

  // 3. 暱稱更新後觸發快取失效，_t 應遞增為穩定版本號（使新版本網址仍能使用 60 秒瀏覽器快取，且不影響其他使用者）
  invalidateUserInfoCache('user1');
  const bustedOptions = userInfoRequestOptions('user1');
  t.equal(bustedOptions.data._t, '0_1', 'HTTP data version _t is set deterministically after invalidation');
  t.equal(
    userInfoRequestOptions('user1').data._t,
    '0_1',
    'subsequent requests reuse the same versioned _t URL so 60s public HTTP cache remains effective'
  );
  t.deepEqual(
    userInfoRequestOptions('untouchedUser').data,
    { id: 'untouchedUser', v: 3 },
    'other users continue using unbusted v=3 query'
  );

  const secondPromise = populateUserLink($container, 'user1');
  t.equal(pendingAjaxCalls.length, 2, 'second AJAX request dispatched bypassing stale memory and HTTP cache');
  const fastRequest = pendingAjaxCalls[1];
  t.equal(fastRequest.data._t, '0_1', 'dispatched AJAX carries deterministic versioned _t parameter');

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
