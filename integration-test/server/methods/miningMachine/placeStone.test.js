import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';
import { resetDatabase } from 'meteor/xolvio:cleaner';
import expect from 'must';
import sinon from 'sinon';
import mustSinon from 'must-sinon';

import { pttUserFactory } from '/dev-utils/factories';
import { dbCompanyStones, stoneDisplayName } from '/db/dbCompanyStones';
import { dbSeason } from '/db/dbSeason';
import { placeStone } from '/server/methods/miningMachine/placeStone';

mustSinon(expect);

describe('method placeStone', function() {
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

  it('should allow the user to place a stone', function() {
    placeStone({ userId, companyId, stoneType });
    dbCompanyStones.findOne({ userId, companyId, stoneType }).must.be.exist();
    Meteor.users.findOne(userId).profile.stones[stoneType].must.be.equal(stoneCount - 1);
  });

  it('should fail if the user has already placed a stone in the specified company', function() {
    dbCompanyStones.insert({ userId, companyId, stoneType, placedAt: new Date() });
    placeStone.bind(null, { userId, companyId, stoneType }).must.throw(Meteor.Error, '您已經在同一家公司投入過石頭了！ [403]');
  });

  it('should fail if the stone amount of the user is not enough', function() {
    Meteor.users.update(userId, { $set: { [`profile.stones.${stoneType}`]: 0 } });
    placeStone.bind(null, { userId, companyId, stoneType }).must.throw(Meteor.Error, `${stoneDisplayName(stoneType)}的數量不足！ [403]`);
  });

  it('should fail if the user tries to retrieve a stone when the mining machine is in operation', function() {
    dbSeason.update(seasonId, { $set: { endDate: new Date(Date.now() + miningMachineOperationTime) } });
    placeStone.bind(null, { userId, companyId, stoneType }).must.throw(Meteor.Error, '現在是挖礦機運轉時間，無法放石！ [403]');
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

  it('should clear the operation marker after a successful placement', function() {
    placeStone({ userId, companyId, stoneType });
    expect(Meteor.users.findOne(userId).profile.stoneOps || []).to.eql([]);
  });

  it('should not lose the stone if the deduction commits but the client receives an error', function() {
    const stub = stubCommitThenThrowOnce(Meteor.users, 'update');
    try {
      placeStone({ userId, companyId, stoneType });
    }
    finally {
      stub.restore();
    }

    dbCompanyStones.find({ userId, companyId }).count().must.equal(1);
    Meteor.users.findOne(userId).profile.stones[stoneType].must.equal(stoneCount - 1);
    expect(Meteor.users.findOne(userId).profile.stoneOps || []).to.eql([]);
  });

  it('should keep exactly one record if the record insert commits but the client receives an error', function() {
    const stub = stubCommitThenThrowOnce(dbCompanyStones, 'insert');
    try {
      placeStone({ userId, companyId, stoneType });
    }
    finally {
      stub.restore();
    }

    dbCompanyStones.find({ userId, companyId }).count().must.equal(1);
    Meteor.users.findOne(userId).profile.stones[stoneType].must.equal(stoneCount - 1);
    expect(Meteor.users.findOne(userId).profile.stoneOps || []).to.eql([]);
  });

  it('should refund the stone if the placement record can never be created', function() {
    const stub = sinon.stub(dbCompanyStones, 'insert').throws(new Error('模擬建立放置紀錄失敗'));
    try {
      placeStone.bind(null, { userId, companyId, stoneType }).must.throw(Meteor.Error, /\[500\]/);
    }
    finally {
      stub.restore();
    }

    expect(dbCompanyStones.findOne({ userId, companyId })).to.not.exist();
    Meteor.users.findOne(userId).profile.stones[stoneType].must.equal(stoneCount);
    expect(Meteor.users.findOne(userId).profile.stoneOps || []).to.eql([]);
  });

  it('should not create a record if the user stone deduction affects no document', function() {
    const stub = sinon.stub(Meteor.users, 'update').returns(0);
    try {
      placeStone.bind(null, { userId, companyId, stoneType }).must.throw(Meteor.Error, /\[403\]/);
    }
    finally {
      stub.restore();
    }

    expect(dbCompanyStones.findOne({ userId, companyId })).to.not.exist();
    Meteor.users.findOne(userId).profile.stones[stoneType].must.equal(stoneCount);
  });

  it('should keep the operation marker and not refund if the record state cannot be confirmed', function() {
    const insertStub = sinon.stub(dbCompanyStones, 'insert').throws(new Error('模擬建立放置紀錄失敗'));
    const findStub = sinon.stub(dbCompanyStones, 'findOne').throws(new Error('模擬無法確認紀錄狀態'));
    try {
      placeStone.bind(null, { userId, companyId, stoneType }).must.throw(Error);
    }
    finally {
      findStub.restore();
      insertStub.restore();
    }

    Meteor.users.findOne(userId).profile.stones[stoneType].must.equal(stoneCount - 1);
    Meteor.users.findOne(userId).profile.stoneOps.length.must.equal(1);
  });
});
