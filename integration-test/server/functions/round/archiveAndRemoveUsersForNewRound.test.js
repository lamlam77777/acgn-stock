import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';
import { resetDatabase } from 'meteor/xolvio:cleaner';
import expect from 'must';
import sinon from 'sinon';

import { dbUserArchive } from '/db/dbUserArchive';
import { editUserAbout } from '/server/methods/accounts/editUserAbout';
import { clearUserAbout } from '/server/methods/accuse/clearUserAbout';
import { archiveAndRemoveUsersForNewRound } from '/server/functions/round/archiveAndRemoveUsersForNewRound';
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
      archiveAndRemoveUsersForNewRound();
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
      archiveAndRemoveUsersForNewRound();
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
});
