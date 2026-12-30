import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';
import { resetDatabase } from 'meteor/xolvio:cleaner';
import expect from 'must';

import { dbUserArchive } from '/db/dbUserArchive';

import '/common/accountsConfig';
import '/server/startup/accountsOnCreateUserHook';

describe('startup accountsOnCreateUserHook and client account creation security', function() {
  this.timeout(10000);

  beforeEach(function() {
    resetDatabase();
  });

  it('should forbid direct client account creation via Accounts.config', function() {
    expect(Accounts._options.forbidClientAccountCreation).to.be.true();

    if (Meteor.server && Meteor.server.method_handlers && Meteor.server.method_handlers.createUser) {
      expect(() => {
        Meteor.server.method_handlers.createUser.call({}, {
          username: 'directClientAttempt',
          password: 'password123'
        });
      }).must.throw(Meteor.Error);
    }
  });

  it('should ignore untrusted nickname, cooldown, roles, ban, money, and stones in options.profile for new users', function() {
    const { newUserInitialMoney, newUserBirthStones } = Meteor.settings.public;

    const userId = Accounts.createUser({
      username: 'maliciousNewUser',
      password: 'password123',
      about: {
        description: '未授權注入簡介'
      },
      profile: {
        validateType: 'PTT',
        name: 'maliciousNewUser',
        nickname: '金管會',
        lastNicknameChangedAt: new Date('2020-01-01T00:00:00.000Z'),
        syncVersion: 999,
        roles: ['superAdmin', 'fscMember'],
        ban: ['accuse'],
        money: 99999999,
        lastSeasonTotalWealth: 88888888,
        voteTickets: 777,
        vouchers: 666,
        stones: {
          birth: 999,
          saint: 999
        }
      }
    });

    const createdUser = Meteor.users.findOne(userId);
    expect(createdUser.profile.validateType).to.equal('PTT');
    expect(createdUser.profile.name).to.equal('maliciousNewUser');
    expect(createdUser.profile.nickname).to.be.undefined();
    expect(createdUser.profile.lastNicknameChangedAt).to.be.undefined();
    expect(createdUser.profile.syncVersion).to.be.undefined();
    expect(createdUser.profile.roles).to.eql([]);
    expect(createdUser.profile.ban).to.eql([]);
    expect(createdUser.profile.money).to.equal(newUserInitialMoney);
    expect(createdUser.profile.lastSeasonTotalWealth).to.equal(0);
    expect(createdUser.profile.voteTickets).to.equal(0);
    expect(createdUser.profile.vouchers).to.equal(0);
    expect(createdUser.profile.stones.birth).to.equal(newUserBirthStones);
    expect(createdUser.profile.stones.saint || 0).to.equal(0);
    expect(createdUser.about).to.eql({ description: '' });

    const archiveDoc = dbUserArchive.findOne(userId);
    expect(archiveDoc).to.exist();
    expect(archiveDoc.status).to.equal('registered');
    expect(archiveDoc.nickname).to.be.undefined();
    expect(archiveDoc.lastNicknameChangedAt).to.be.undefined();
    expect(archiveDoc.syncVersion).to.be.undefined();
    expect(archiveDoc.roles).to.eql([]);
    expect(archiveDoc.ban).to.eql([]);
    expect(archiveDoc.saintStones).to.equal(0);
    expect(archiveDoc.about).to.eql({ description: '' });
  });

  it('should restore nickname, cooldown, syncVersion, and roles only from trusted dbUserArchive and scrub invalid archived nicknames', function() {
    const archivedChangedAt = new Date('2026-12-20T00:00:00.000Z');
    dbUserArchive.insert({
      _id: 'trusted-archive-id',
      status: 'archived',
      name: 'returningVeteran',
      validateType: 'PTT',
      nickname: '跨賽季老玩家',
      lastNicknameChangedAt: archivedChangedAt,
      syncVersion: 7,
      roles: ['fscMember'],
      saintStones: 4,
      ban: ['chat'],
      about: {
        description: '封存個人簡介'
      }
    });

    const restoredUserId = Accounts.createUser({
      username: 'returningVeteran',
      password: 'password123',
      profile: {
        validateType: 'PTT',
        name: 'returningVeteran',
        nickname: '系統',
        roles: ['superAdmin']
      }
    });

    expect(restoredUserId).to.equal('trusted-archive-id');
    const restoredUser = Meteor.users.findOne(restoredUserId);
    expect(restoredUser.profile.nickname).to.equal('跨賽季老玩家');
    expect(restoredUser.profile.lastNicknameChangedAt.getTime()).to.equal(archivedChangedAt.getTime());
    expect(restoredUser.profile.syncVersion).to.equal(7);
    expect(restoredUser.profile.roles).to.eql(['fscMember']);
    expect(restoredUser.profile.stones.saint).to.equal(4);
    expect(restoredUser.profile.ban).to.eql(['chat']);
    expect(restoredUser.about).to.eql({ description: '封存個人簡介' });
    expect(dbUserArchive.findOne(restoredUserId).status).to.equal('registered');

    // 若封存資料含有保留字等非法暱稱，復原時應予以拒絕並同步清除封存庫非法暱稱
    dbUserArchive.insert({
      _id: 'invalid-nick-archive-id',
      status: 'archived',
      name: 'invalidArchivedNickUser',
      validateType: 'PTT',
      nickname: '金管會',
      roles: [],
      saintStones: 0,
      ban: [],
      about: {
        description: ''
      }
    });

    const scrubbedUserId = Accounts.createUser({
      username: 'invalidArchivedNickUser',
      password: 'password123',
      profile: {
        validateType: 'PTT',
        name: 'invalidArchivedNickUser'
      }
    });

    expect(scrubbedUserId).to.equal('invalid-nick-archive-id');
    expect(Meteor.users.findOne(scrubbedUserId).profile.nickname).to.be.undefined();
    expect(dbUserArchive.findOne(scrubbedUserId).nickname).to.be.undefined();
  });
});
