import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';
import { resetDatabase } from 'meteor/xolvio:cleaner';
import expect from 'must';
import sinon from 'sinon';

import { dbResourceLock } from '/db/dbResourceLock';
import { dbUserArchive } from '/db/dbUserArchive';
import { USER_ARCHIVE_LOCK_ID, ACCOUNT_CREATION_LOCK_ID } from '/server/imports/threading/userArchiveLock';
import { archiveAndRemoveUsersForNewRound } from '/server/functions/round/archiveAndRemoveUsersForNewRound';
import { installAccountCreationLock } from '/server/startup/accountsInsertUserDocLock';
import { pttUserFactory } from '/dev-utils/factories';

import '/server/startup/accountsOnCreateUserHook';

describe('account creation lock', function() {
  this.timeout(10000);

  beforeEach(function() {
    resetDatabase();
  });

  it('should create accounts normally and release the account creation lock afterwards', function() {
    const userId = Accounts.createUser(pttUserFactory.build());

    expect(Meteor.users.findOne(userId)).to.exist();
    expect(dbResourceLock.find({}).count()).to.equal(0);
  });

  it('should release the account creation lock even if account creation fails', function() {
    const userData = pttUserFactory.build();
    Accounts.createUser(userData);

    expect(() => {
      Accounts.createUser(userData);
    }).must.throw(Meteor.Error);
    expect(dbResourceLock.find({ _id: ACCOUNT_CREATION_LOCK_ID }).count()).to.equal(0);
  });

  [USER_ARCHIVE_LOCK_ID, 'season'].forEach((lockId) => {
    it(`should reject account creation and restoration while the ${lockId} lock is held`, function() {
      const userData = pttUserFactory.build();
      const userId = Accounts.createUser(userData);
      archiveAndRemoveUsersForNewRound();
      expect(dbUserArchive.findOne(userId).status).to.equal('archived');

      dbResourceLock.insert({ _id: lockId, task: 'doRoundWorks', threadId: 'test-thread', time: new Date() });
      try {
        expect(() => {
          Accounts.createUser(userData);
        }).must.throw(Meteor.Error, /\[503\]/);
        expect(() => {
          Accounts.createUser(pttUserFactory.build());
        }).must.throw(Meteor.Error, /\[503\]/);
      }
      finally {
        dbResourceLock.remove(lockId);
      }

      expect(Meteor.users.find({}).count()).to.equal(0);
      expect(dbUserArchive.findOne(userId).status).to.equal('archived');
      expect(dbResourceLock.find({}).count()).to.equal(0);
    });
  });

  it('should restore an archived user after the round archive finished and keep it in Meteor.users', function() {
    const userData = pttUserFactory.build();
    const userId = Accounts.createUser(userData);
    Meteor.users.update(userId, { $addToSet: { 'profile.roles': 'fscMember' }, $inc: { 'profile.syncVersion': 1 } });
    archiveAndRemoveUsersForNewRound();

    const restoredId = Accounts.createUser(userData);

    expect(restoredId).to.equal(userId);
    expect(Meteor.users.findOne(restoredId).profile.roles).to.eql(['fscMember']);
    expect(dbUserArchive.findOne(userId).status).to.equal('registered');
    expect(dbResourceLock.find({}).count()).to.equal(0);
  });

  it('should make the round archive wait for in-flight account creation before sweeping users', function() {
    const userId = Accounts.createUser(pttUserFactory.build());
    dbResourceLock.insert({ _id: ACCOUNT_CREATION_LOCK_ID, task: 'insertUserDoc', threadId: 'inflight-create', time: new Date() });

    let sleepCount = 0;
    const lateUserId = 'late-created-user';
    sinon.stub(Meteor, '_sleepForMs').callsFake(() => {
      sleepCount += 1;
      if (sleepCount === 1) {
        // 模擬進行中的建帳在封存流程等待期間完成寫入並釋放鎖
        Meteor.users.insert({
          _id: lateUserId,
          username: 'lateUser',
          profile: { name: 'lateUser', validateType: 'PTT', roles: [], ban: [], stones: {}, syncVersion: 0 },
          about: { description: '' }
        });
        dbResourceLock.remove(ACCOUNT_CREATION_LOCK_ID);
      }
    });

    try {
      archiveAndRemoveUsersForNewRound();
    }
    finally {
      Meteor._sleepForMs.restore();
    }

    expect(sleepCount).to.be.above(0);
    expect(Meteor.users.find({}).count()).to.equal(0);
    expect(dbUserArchive.findOne(userId).status).to.equal('archived');
    expect(dbUserArchive.findOne(lateUserId).status).to.equal('archived');
    expect(dbResourceLock.find({}).count()).to.equal(0);
  });

  it('should only install the account creation lock once', function() {
    const lockedInsertUserDoc = Accounts.insertUserDoc;
    installAccountCreationLock(Accounts);

    expect(Accounts.insertUserDoc).to.equal(lockedInsertUserDoc);
  });
});
