import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';
import { resetDatabase } from 'meteor/xolvio:cleaner';
import expect from 'must';
import sinon from 'sinon';

import { dbLog } from '/db/dbLog';
import { dbResourceLock } from '/db/dbResourceLock';
import { dbSeason } from '/db/dbSeason';
import { dbUserArchive } from '/db/dbUserArchive';
import { USER_ARCHIVE_LOCK_ID, ADMIN_GIFT_LOCK_ID } from '/server/imports/threading/userArchiveLock';
import { editUserAbout } from '/server/methods/accounts/editUserAbout';
import { assignUserRole } from '/server/methods/accounts/assignUserRole';
import { unassignUserRole } from '/server/methods/accounts/unassignUserRole';
import { clearUserAbout } from '/server/methods/accuse/clearUserAbout';
import { banUser } from '/server/methods/accuse/banUser';
import { adminSendGift } from '/server/methods/admin/adminSendGift';
import { placeStone } from '/server/methods/miningMachine/placeStone';
import {
  archiveAndRemoveSingleUser,
  archiveAndRemoveUsersForNewRound
} from '/server/functions/round/archiveAndRemoveUsersForNewRound';
import { pttUserFactory } from '/dev-utils/factories';

import '/server/startup/accountsOnCreateUserHook';

describe('function archiveAndRemoveUsersForNewRound', function() {
  this.timeout(10000);

  let userId;

  beforeEach(function() {
    resetDatabase();
    userId = Accounts.createUser(pttUserFactory.build());
  });

  it('should archive all users with nickname, cooldown, syncVersion, roles, and saintStones and remove Meteor.users', function() {
    const secondUserId = Accounts.createUser(pttUserFactory.build());
    editUserAbout(userId, {
      description: '賽季結束個人簡介',
      picture: null,
      nickname: '賽季霸主'
    });
    Meteor.users.update(userId, {
      $set: {
        'profile.roles': ['fscMember'],
        'profile.stones.saint': 6,
        'profile.ban': ['chat']
      }
    });

    archiveAndRemoveUsersForNewRound();

    expect(Meteor.users.find({}).count()).to.equal(0);

    const firstArchive = dbUserArchive.findOne(userId);
    expect(firstArchive.status).to.equal('archived');
    expect(firstArchive.nickname).to.equal('賽季霸主');
    expect(firstArchive.lastNicknameChangedAt).to.be.a(Date);
    expect(firstArchive.syncVersion).to.equal(1);
    expect(firstArchive.about).to.eql({ description: '賽季結束個人簡介' });
    expect(firstArchive.roles).to.eql(['fscMember']);
    expect(firstArchive.saintStones).to.equal(6);
    expect(firstArchive.ban).to.eql(['chat']);

    const secondArchive = dbUserArchive.findOne(secondUserId);
    expect(secondArchive.status).to.equal('archived');
    expect(secondArchive.nickname).to.be.undefined();
  });

  it('should never overwrite newer nickname when editUserAbout completes after round archive reads stale snapshot', function() {
    const expiredDate = new Date(Date.now() - 86400000 - 5000);
    Meteor.users.update(userId, {
      $set: {
        'profile.nickname': '舊名稱',
        'profile.lastNicknameChangedAt': expiredDate,
        'profile.syncVersion': 10,
        'profile.roles': ['fscMember'],
        'profile.stones.saint': 5
      }
    });
    dbUserArchive.update(userId, {
      $set: {
        nickname: '舊名稱',
        lastNicknameChangedAt: expiredDate,
        syncVersion: 10
      }
    });

    const originalArchiveUpdate = dbUserArchive.update.bind(dbUserArchive);
    let didTriggerConcurrentEdit = false;

    sinon.stub(dbUserArchive, 'update').callsFake((...args) => {
      if (! didTriggerConcurrentEdit) {
        didTriggerConcurrentEdit = true;
        // 換季流程已讀取版本 10（「舊名稱」）的主檔快照，在準備寫入封存庫前，
        // 使用者同時成功將主檔與封存庫更新至版本 11（「新名稱」）
        editUserAbout(userId, {
          description: '換季瞬間最新簡介',
          picture: null,
          nickname: '新名稱'
        });
      }

      return originalArchiveUpdate(...args);
    });

    try {
      archiveAndRemoveUsersForNewRound({ useResourceLock: false });
    }
    finally {
      dbUserArchive.update.restore();
    }

    expect(Meteor.users.find({}).count()).to.equal(0);

    const archivedUser = dbUserArchive.findOne(userId);
    expect(archivedUser.status).to.equal('archived');
    expect(archivedUser.syncVersion).to.equal(11);
    expect(archivedUser.nickname).to.equal('新名稱');
    expect(archivedUser.about).to.eql({ description: '換季瞬間最新簡介' });
    expect(archivedUser.roles).to.eql(['fscMember']);
    expect(archivedUser.saintStones).to.equal(5);
  });

  it('should re-sync before deleting Meteor.users if nickname is cleared right before conditional user removal', function() {
    const expiredDate = new Date(Date.now() - 86400000 - 5000);
    Meteor.users.update(userId, {
      $set: {
        'profile.nickname': '待清除暱稱',
        'profile.lastNicknameChangedAt': expiredDate,
        'profile.syncVersion': 10,
        about: { description: '舊簡介' }
      }
    });
    dbUserArchive.update(userId, {
      $set: {
        nickname: '待清除暱稱',
        lastNicknameChangedAt: expiredDate,
        syncVersion: 10,
        about: { description: '舊簡介' }
      }
    });

    const originalUsersRemove = Meteor.users.remove.bind(Meteor.users);
    let didTriggerConcurrentClear = false;

    sinon.stub(Meteor.users, 'remove').callsFake((...args) => {
      if (! didTriggerConcurrentClear) {
        didTriggerConcurrentClear = true;
        // 換季流程已完成版本 10 的封存寫入、準備移除主檔前，金管會同時執行清除個人資訊（遞增至版本 11）
        clearUserAbout(
          {
            _id: 'fsc-admin',
            profile: { roles: ['fscMember'] }
          },
          {
            userId,
            reason: '換季前清除違規暱稱'
          }
        );
      }

      return originalUsersRemove(...args);
    });

    try {
      archiveAndRemoveUsersForNewRound({ useResourceLock: false });
    }
    finally {
      Meteor.users.remove.restore();
    }

    expect(Meteor.users.find({}).count()).to.equal(0);

    const archivedUser = dbUserArchive.findOne(userId);
    expect(archivedUser.status).to.equal('archived');
    expect(archivedUser.syncVersion).to.equal(11);
    expect(archivedUser.nickname).to.be.undefined();
    expect(archivedUser.about).to.eql({ description: '' });
  });

  it('should retain concurrent assignUserRole, banUser, and adminSendGift saintStone updates after initial snapshot read', function() {
    Meteor.users.update(userId, {
      $set: {
        'profile.syncVersion': 10,
        'profile.roles': [],
        'profile.ban': [],
        'profile.stones.saint': 2
      }
    });
    dbUserArchive.update(userId, {
      $set: {
        syncVersion: 10,
        roles: [],
        ban: [],
        saintStones: 2
      }
    });

    const superAdmin = {
      _id: 'super-admin',
      profile: { roles: ['superAdmin'] }
    };
    const fscAdmin = {
      _id: 'fsc-admin',
      profile: { roles: ['fscMember'] }
    };

    const originalArchiveUpdate = dbUserArchive.update.bind(dbUserArchive);
    let didTriggerConcurrentMutations = false;

    sinon.stub(dbUserArchive, 'update').callsFake((...args) => {
      if (! didTriggerConcurrentMutations) {
        didTriggerConcurrentMutations = true;
        assignUserRole(superAdmin, {
          userId,
          role: 'fscMember',
          reason: '換季前指派金管會'
        });
        banUser(fscAdmin, {
          userId,
          reason: '換季前禁言',
          banType: 'chat'
        });
        adminSendGift(superAdmin, {
          userType: 'specified',
          giftType: 'saintStone',
          amount: 4,
          reason: '換季前補償聖晶石',
          users: [userId]
        });
      }

      return originalArchiveUpdate(...args);
    });

    try {
      archiveAndRemoveUsersForNewRound({ useResourceLock: false });
    }
    finally {
      dbUserArchive.update.restore();
    }

    expect(Meteor.users.find({}).count()).to.equal(0);

    const archivedUser = dbUserArchive.findOne(userId);
    expect(archivedUser.status).to.equal('archived');
    expect(archivedUser.syncVersion).to.equal(13);
    expect(archivedUser.roles).to.eql(['fscMember']);
    expect(archivedUser.ban).to.eql(['chat']);
    expect(archivedUser.saintStones).to.equal(6);
  });

  it('should re-sync before deleting Meteor.users if unassignUserRole, unban, and placeStone saint run before removal', function() {
    const { miningMachineOperationTime } = Meteor.settings.public;
    dbSeason.insert({
      ordinal: 1,
      beginDate: new Date(Date.now() - 86400000),
      endDate: new Date(Date.now() + miningMachineOperationTime + 60000),
      userCount: 1,
      companiesCount: 1,
      productCount: 0
    });

    Meteor.users.update(userId, {
      $set: {
        'profile.syncVersion': 10,
        'profile.roles': ['fscMember'],
        'profile.ban': ['chat'],
        'profile.stones.saint': 5
      }
    });
    dbUserArchive.update(userId, {
      $set: {
        syncVersion: 10,
        roles: ['fscMember'],
        ban: ['chat'],
        saintStones: 5
      }
    });

    const superAdmin = {
      _id: 'super-admin',
      profile: { roles: ['superAdmin'] }
    };
    const fscAdmin = {
      _id: 'fsc-admin',
      profile: { roles: ['fscMember'] }
    };

    const originalUsersRemove = Meteor.users.remove.bind(Meteor.users);
    let didTriggerConcurrentUpdates = false;

    sinon.stub(Meteor.users, 'remove').callsFake((...args) => {
      if (! didTriggerConcurrentUpdates) {
        didTriggerConcurrentUpdates = true;
        unassignUserRole(superAdmin, {
          userId,
          role: 'fscMember',
          reason: '換季前解除金管會'
        });
        banUser(fscAdmin, {
          userId,
          reason: '換季前解除禁言',
          banType: 'chat'
        });
        placeStone({
          userId,
          companyId: 'round-test-company',
          stoneType: 'saint'
        });
      }

      return originalUsersRemove(...args);
    });

    try {
      archiveAndRemoveUsersForNewRound({ useResourceLock: false });
    }
    finally {
      Meteor.users.remove.restore();
    }

    expect(Meteor.users.find({}).count()).to.equal(0);

    const archivedUser = dbUserArchive.findOne(userId);
    expect(archivedUser.status).to.equal('archived');
    expect(archivedUser.syncVersion).to.equal(13);
    expect(archivedUser.roles).to.eql([]);
    expect(archivedUser.ban).to.eql([]);
    expect(archivedUser.saintStones).to.equal(4);
  });

  it('should never downgrade newer roles, ban, or saintStones in dbUserArchive from a stale snapshot', function() {
    Meteor.users.update(userId, {
      $set: {
        'profile.syncVersion': 10,
        'profile.roles': ['planner'],
        'profile.ban': ['deal'],
        'profile.stones.saint': 2
      }
    });
    dbUserArchive.update(userId, {
      $set: {
        status: 'archived',
        syncVersion: 12,
        roles: ['fscMember'],
        ban: ['chat'],
        saintStones: 9
      }
    });

    expect(() => {
      archiveAndRemoveSingleUser(userId);
    }).must.throw(Meteor.Error);

    expect(Meteor.users.findOne(userId)).to.exist();

    const archivedUser = dbUserArchive.findOne(userId);
    expect(archivedUser.status).to.equal('archived');
    expect(archivedUser.syncVersion).to.equal(12);
    expect(archivedUser.roles).to.eql(['fscMember']);
    expect(archivedUser.ban).to.eql(['chat']);
    expect(archivedUser.saintStones).to.equal(9);
  });

  it('should reject and skip logging when round archive removes user after admin method read and before update', function() {
    const superAdmin = {
      _id: 'super-admin',
      profile: { roles: ['superAdmin'] }
    };
    const fscAdmin = {
      _id: 'fsc-admin',
      profile: { roles: ['fscMember'] }
    };

    const runReverseRaceCase = ({ setupFn, actionFn, expectedLogType, verifyArchiveFn }) => {
      const targetUserId = Accounts.createUser(pttUserFactory.build());
      setupFn(targetUserId);

      const originalUsersUpdate = Meteor.users.update.bind(Meteor.users);
      let didArchiveBeforeUpdate = false;

      sinon.stub(Meteor.users, 'update').callsFake((...args) => {
        if (! didArchiveBeforeUpdate) {
          didArchiveBeforeUpdate = true;
          archiveAndRemoveSingleUser(targetUserId);
        }

        return originalUsersUpdate(...args);
      });

      try {
        expect(() => {
          actionFn(targetUserId);
        }).must.throw(Meteor.Error);
      }
      finally {
        Meteor.users.update.restore();
      }

      expect(dbLog.find({ logType: expectedLogType }).count()).to.equal(0);
      verifyArchiveFn(dbUserArchive.findOne(targetUserId));
    };

    runReverseRaceCase({
      setupFn: (targetId) => {
        Meteor.users.update(targetId, { $set: { 'profile.roles': [] } });
      },
      actionFn: (targetId) => {
        assignUserRole(superAdmin, {
          userId: targetId,
          role: 'fscMember',
          reason: '反向競態指派'
        });
      },
      expectedLogType: '身份指派',
      verifyArchiveFn: (archived) => {
        expect(archived.roles).to.eql([]);
      }
    });

    runReverseRaceCase({
      setupFn: (targetId) => {
        Meteor.users.update(targetId, { $set: { 'profile.roles': ['fscMember'] } });
      },
      actionFn: (targetId) => {
        unassignUserRole(superAdmin, {
          userId: targetId,
          role: 'fscMember',
          reason: '反向競態解除'
        });
      },
      expectedLogType: '身份解除',
      verifyArchiveFn: (archived) => {
        expect(archived.roles).to.eql(['fscMember']);
      }
    });

    runReverseRaceCase({
      setupFn: (targetId) => {
        Meteor.users.update(targetId, { $set: { 'profile.ban': [] } });
      },
      actionFn: (targetId) => {
        banUser(fscAdmin, {
          userId: targetId,
          reason: '反向競態禁言',
          banType: 'chat'
        });
      },
      expectedLogType: '禁止聊天',
      verifyArchiveFn: (archived) => {
        expect(archived.ban).to.eql([]);
      }
    });

    runReverseRaceCase({
      setupFn: (targetId) => {
        Meteor.users.update(targetId, { $set: { 'profile.stones.saint': 3 } });
      },
      actionFn: (targetId) => {
        adminSendGift(superAdmin, {
          userType: 'specified',
          giftType: 'saintStone',
          amount: 5,
          reason: '反向競態指定送禮',
          users: [targetId]
        });
      },
      expectedLogType: '營運送禮',
      verifyArchiveFn: (archived) => {
        expect(archived.saintStones).to.equal(3);
      }
    });

    // 清空所有使用者以驗證 userType: 'all' 在更新筆數為 0 時也不得寫入成功紀錄
    Meteor.users.remove({});
    expect(() => {
      adminSendGift(superAdmin, {
        userType: 'all',
        giftType: 'saintStone',
        amount: 2,
        reason: '無目標全體送禮'
      });
    }).must.throw(Meteor.Error);
    expect(dbLog.find({ logType: '營運送禮' }).count()).to.equal(0);
  });

  it('should reject admin and user profile mutations on server when season or userArchive lock is active', function() {
    const superAdmin = {
      _id: 'super-admin',
      profile: { roles: ['superAdmin'] }
    };
    const fscAdmin = {
      _id: 'fsc-admin',
      profile: { roles: ['fscMember'] }
    };

    const assertAllRejected = (lockId) => {
      dbResourceLock.insert({
        _id: lockId,
        task: 'doRoundWorks',
        threadId: 'test-thread',
        time: new Date()
      });

      try {
        expect(() => {
          assignUserRole(superAdmin, {
            userId,
            role: 'fscMember',
            reason: '鎖定期間指派'
          });
        }).must.throw(Meteor.Error, /\[503\]/);

        expect(() => {
          unassignUserRole(superAdmin, {
            userId,
            role: 'fscMember',
            reason: '鎖定期間解除'
          });
        }).must.throw(Meteor.Error, /\[503\]/);

        expect(() => {
          banUser(fscAdmin, {
            userId,
            reason: '鎖定期間禁言',
            banType: 'chat'
          });
        }).must.throw(Meteor.Error, /\[503\]/);

        expect(() => {
          adminSendGift(superAdmin, {
            userType: 'specified',
            giftType: 'saintStone',
            amount: 1,
            reason: '鎖定期間送禮',
            users: [userId]
          });
        }).must.throw(Meteor.Error, /\[503\]/);

        expect(() => {
          editUserAbout(userId, {
            description: '鎖定期間修改簡介',
            picture: null,
            nickname: '新暱稱'
          });
        }).must.throw(Meteor.Error, /\[503\]/);

        expect(() => {
          clearUserAbout(fscAdmin, {
            userId,
            reason: '鎖定期間清除簡介'
          });
        }).must.throw(Meteor.Error, /\[503\]/);
      }
      finally {
        dbResourceLock.remove(lockId);
      }
    };

    assertAllRejected('season');
    assertAllRejected(USER_ARCHIVE_LOCK_ID);

    expect(dbLog.find({
      logType: {
        $in: ['身份指派', '身份解除', '禁止聊天', '營運送禮', '修改暱稱', '清除簡介']
      }
    }).count()).to.equal(0);
  });

  it('should wait for in-flight user and adminSendGift locks before archiving users for new round', function() {
    const userLockId = `user${userId}`;
    dbResourceLock.insert({
      _id: ADMIN_GIFT_LOCK_ID,
      task: 'adminSendGift',
      threadId: 'inflight-gift',
      time: new Date()
    });
    dbResourceLock.insert({
      _id: userLockId,
      task: 'assignUserRole',
      threadId: 'inflight-role',
      time: new Date()
    });

    const originalSleep = Meteor._sleepForMs;
    let sleepCount = 0;

    sinon.stub(Meteor, '_sleepForMs').callsFake(() => {
      sleepCount += 1;
      if (sleepCount === 1) {
        // 模擬進行中的送禮與指派操作完成並釋放鎖
        Meteor.users.update(userId, {
          $addToSet: { 'profile.roles': 'fscMember' },
          $inc: {
            'profile.stones.saint': 5,
            'profile.syncVersion': 2
          }
        });
        dbResourceLock.remove(ADMIN_GIFT_LOCK_ID);
        dbResourceLock.remove(userLockId);
      }
    });

    try {
      archiveAndRemoveUsersForNewRound();
    }
    finally {
      if (Meteor._sleepForMs.restore) {
        Meteor._sleepForMs.restore();
      }
      else {
        Meteor._sleepForMs = originalSleep;
      }
    }

    expect(sleepCount).to.be.above(0);
    expect(Meteor.users.find({}).count()).to.equal(0);
    expect(dbResourceLock.find({}).count()).to.equal(0);

    const archivedUser = dbUserArchive.findOne(userId);
    expect(archivedUser.status).to.equal('archived');
    expect(archivedUser.roles).to.eql(['fscMember']);
    expect(archivedUser.saintStones).to.equal(5);
    expect(archivedUser.syncVersion).to.equal(2);
  });

  it('should re-sync before deleting Meteor.users if lastNicknameChangedAt changes without version bump', function() {
    const initialChangedAt = new Date('2026-12-20T00:00:00.000Z');
    const updatedChangedAt = new Date('2026-12-25T12:00:00.000Z');

    Meteor.users.update(userId, {
      $set: {
        'profile.nickname': '測試玩家',
        'profile.lastNicknameChangedAt': initialChangedAt,
        'profile.syncVersion': 10
      }
    });
    dbUserArchive.update(userId, {
      $set: {
        nickname: '測試玩家',
        lastNicknameChangedAt: initialChangedAt,
        syncVersion: 10
      }
    });

    const originalUsersRemove = Meteor.users.remove.bind(Meteor.users);
    let didMutateCooldown = false;

    sinon.stub(Meteor.users, 'remove').callsFake((...args) => {
      if (! didMutateCooldown) {
        didMutateCooldown = true;
        Meteor.users.update(userId, {
          $set: {
            'profile.lastNicknameChangedAt': updatedChangedAt
          }
        });
      }

      return originalUsersRemove(...args);
    });

    try {
      archiveAndRemoveUsersForNewRound({ useResourceLock: false });
    }
    finally {
      Meteor.users.remove.restore();
    }

    expect(Meteor.users.find({}).count()).to.equal(0);

    const archivedUser = dbUserArchive.findOne(userId);
    expect(archivedUser.status).to.equal('archived');
    expect(archivedUser.syncVersion).to.equal(10);
    expect(archivedUser.lastNicknameChangedAt.getTime()).to.equal(updatedChangedAt.getTime());
  });
});
