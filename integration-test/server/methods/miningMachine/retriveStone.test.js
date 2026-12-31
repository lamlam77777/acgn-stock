import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';
import { resetDatabase } from 'meteor/xolvio:cleaner';
import expect from 'must';
import sinon from 'sinon';
import mustSinon from 'must-sinon';

import { pttUserFactory } from '/dev-utils/factories';
import { dbCompanyStones } from '/db/dbCompanyStones';
import { dbSeason } from '/db/dbSeason';
import { retrieveStone } from '/server/methods/miningMachine/retrieveStone';

mustSinon(expect);

describe('method retrieveStone', function() {
  this.timeout(10000);

  let clock;
  let userId;
  let seasonId;
  const companyId = 'someCompany';
  const stoneType = 'saint';
  const stoneCount = 10;
  const { miningMachineOperationTime } = Meteor.settings.public;

  beforeEach(function() {
    resetDatabase();

    clock = sinon.useFakeTimers();

    userId = Accounts.createUser(pttUserFactory.build());
    Meteor.users.update(userId, { $set: { [`profile.stones.${stoneType}`]: stoneCount } });
    seasonId = dbSeason.insert({ endDate: new Date(Date.now() + miningMachineOperationTime + 1) }, { validate: false });
  });

  afterEach(function() {
    clock.restore();
  });

  it('should let the user retrieve a stone placed in the specified company', function() {
    const companyStonesId = dbCompanyStones.insert({ userId, companyId, stoneType, placedAt: new Date() });
    retrieveStone({ userId, companyId });
    expect(dbCompanyStones.findOne(companyStonesId)).to.not.exist();
    Meteor.users.findOne(userId).profile.stones[stoneType].must.equal(stoneCount + 1);
  });

  it('should fail if the user has not placed a stone in the specified company', function() {
    retrieveStone.bind(null, { userId, companyId }).must.throw(Meteor.Error, '您並未在此公司放置石頭！ [403]');
  });

  it('should fail if the user tries to retrieve a stone when the mining machine is in operation', function() {
    dbSeason.update(seasonId, { $set: { endDate: new Date(Date.now() + miningMachineOperationTime) } });
    retrieveStone.bind(null, { userId, companyId }).must.throw(Meteor.Error, '現在是挖礦機運轉時間，無法放石！ [403]');
  });

  // 模擬「資料庫已提交寫入，但用戶端收到例外」：先執行原始寫入，再於第一次呼叫時拋出例外
  function stubCommitThenThrowOnce(collection, method) {
    const original = collection[method].bind(collection);
    let thrown = false;

    return sinon.stub(collection, method).callsFake((...args) => {
      const result = original(...args);
      if (! thrown) {
        thrown = true;
        throw new Error('模擬寫入已生效但回應失敗');
      }

      return result;
    });
  }

  it('should clear the operation marker after a successful retrieval', function() {
    dbCompanyStones.insert({ userId, companyId, stoneType, placedAt: new Date() });
    retrieveStone({ userId, companyId });
    expect(Meteor.users.findOne(userId).profile.stoneOps || []).to.eql([]);
  });

  it('should return the stone exactly once if the credit commits but the client receives an error', function() {
    dbCompanyStones.insert({ userId, companyId, stoneType, placedAt: new Date() });
    const stub = stubCommitThenThrowOnce(Meteor.users, 'update');
    try {
      retrieveStone({ userId, companyId });
    }
    finally {
      stub.restore();
    }

    expect(dbCompanyStones.findOne({ userId, companyId })).to.not.exist();
    Meteor.users.findOne(userId).profile.stones[stoneType].must.equal(stoneCount + 1);
    expect(Meteor.users.findOne(userId).profile.stoneOps || []).to.eql([]);
  });

  it('should not re-insert the record or return the stone twice if the removal commits but the client receives an error', function() {
    dbCompanyStones.insert({ userId, companyId, stoneType, placedAt: new Date() });
    const stub = stubCommitThenThrowOnce(dbCompanyStones, 'remove');
    try {
      retrieveStone({ userId, companyId });
    }
    finally {
      stub.restore();
    }

    expect(dbCompanyStones.findOne({ userId, companyId })).to.not.exist();
    Meteor.users.findOne(userId).profile.stones[stoneType].must.equal(stoneCount + 1);
    expect(Meteor.users.findOne(userId).profile.stoneOps || []).to.eql([]);
  });

  it('should take the stone back if the placement record can never be removed', function() {
    const companyStonesId = dbCompanyStones.insert({ userId, companyId, stoneType, placedAt: new Date() });
    const stub = sinon.stub(dbCompanyStones, 'remove').throws(new Error('模擬移除放置紀錄失敗'));
    try {
      retrieveStone.bind(null, { userId, companyId }).must.throw(Meteor.Error, /\[500\]/);
    }
    finally {
      stub.restore();
    }

    expect(dbCompanyStones.findOne(companyStonesId)).to.exist();
    Meteor.users.findOne(userId).profile.stones[stoneType].must.equal(stoneCount);
    expect(Meteor.users.findOne(userId).profile.stoneOps || []).to.eql([]);
  });

  it('should keep the record untouched if returning the stone affects no user document', function() {
    const companyStonesId = dbCompanyStones.insert({ userId, companyId, stoneType, placedAt: new Date() });
    const stub = sinon.stub(Meteor.users, 'update').returns(0);
    try {
      retrieveStone.bind(null, { userId, companyId }).must.throw(Meteor.Error, /\[404\]/);
    }
    finally {
      stub.restore();
    }

    expect(dbCompanyStones.findOne(companyStonesId)).to.exist();
    Meteor.users.findOne(userId).profile.stones[stoneType].must.equal(stoneCount);
  });

  it('should not return the stone twice when retried after an unconfirmed removal', function() {
    dbCompanyStones.insert({ userId, companyId, stoneType, placedAt: new Date() });
    const removeStub = sinon.stub(dbCompanyStones, 'remove').throws(new Error('模擬移除失敗'));
    const originalFindOne = dbCompanyStones.findOne.bind(dbCompanyStones);
    let findCalls = 0;
    // 前兩次查詢（方法開頭與鎖定後重跑取得放置紀錄）正常，其後無法確認紀錄狀態
    const findStub = sinon.stub(dbCompanyStones, 'findOne').callsFake((...args) => {
      findCalls += 1;
      if (findCalls > 2) {
        throw new Error('模擬無法確認紀錄狀態');
      }

      return originalFindOne(...args);
    });
    try {
      expect(() => {
        retrieveStone({ userId, companyId });
      }).to.throw(Error);
    }
    finally {
      findStub.restore();
      removeStub.restore();
    }

    // 標記仍保留，已歸還一次；重試時不應再歸還
    Meteor.users.findOne(userId).profile.stones[stoneType].must.equal(stoneCount + 1);
    retrieveStone({ userId, companyId });
    Meteor.users.findOne(userId).profile.stones[stoneType].must.equal(stoneCount + 1);
    expect(dbCompanyStones.findOne({ userId, companyId })).to.not.exist();
    expect(Meteor.users.findOne(userId).profile.stoneOps || []).to.eql([]);
  });
});
