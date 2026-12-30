import http from 'http';
import { Meteor } from 'meteor/meteor';
import { resetDatabase } from 'meteor/xolvio:cleaner';
import { Accounts } from 'meteor/accounts-base';
import expect from 'must';
import faker from 'faker';
import sinon from 'sinon';

import { dbLog } from '/db/dbLog';
import { dbUserArchive } from '/db/dbUserArchive';
import { editUserAbout } from '/server/methods/accounts/editUserAbout';
import { pttUserFactory } from '/dev-utils/factories';

import '/server/startup/accountsOnCreateUserHook';

describe('method editUserAbout', function() {
  this.timeout(10000);

  let userId;
  let description = '';
  let picture = null;
  let nickname;

  beforeEach(function() {
    resetDatabase();

    userId = Accounts.createUser(pttUserFactory.build());
    description = faker.random.words();
    picture = null;
    nickname = undefined;
  });

  const runEditUserAbout = () => {
    const payload = { description, picture };
    if (nickname !== undefined) {
      payload.nickname = nickname;
    }

    return editUserAbout.bind(null, userId, payload);
  };

  it('should fail if the user is not exist', function() {
    Meteor.users.remove({});

    runEditUserAbout().must.throw(Meteor.Error, `找不到識別碼為「${userId}」的使用者！ [404]`);
  });

  it('should fail if the user is been banned edit user about', function() {
    Meteor.users.update(userId, { $addToSet: { 'profile.ban': 'editUserAbout' } });

    runEditUserAbout().must.throw(Meteor.Error, `您現在被金融管理會禁止了編輯個人資訊！ [403]`);
  });

  it('should fail if picture is not valid url', function() {
    picture = faker.lorem.words().replace(/ /g, '');

    runEditUserAbout().must.throw(Meteor.Error, `「${picture}」並非合法的網址！ [403]`);
  });

  // TODO: fix test case in the future
  it.skip(`should success update user.about`, function() {
    picture = faker.image.avatar();
    runEditUserAbout().must.not.throw();

    const user = Meteor.users.findOne(userId);
    expect(user.about).to.eql({ description, picture });
  });

  describe('custom nickname', function() {
    it('should set custom nickname, sync dbUserArchive, and record log', function() {
      nickname = '  風王結界  ';
      runEditUserAbout().must.not.throw();

      const user = Meteor.users.findOne(userId);
      expect(user.profile.nickname).to.equal('風王結界');
      expect(user.profile.lastNicknameChangedAt).to.be.a(Date);
      expect(user.about).to.eql({ description });

      const archiveUser = dbUserArchive.findOne(userId);
      expect(archiveUser.nickname).to.equal('風王結界');
      expect(archiveUser.lastNicknameChangedAt).to.be.a(Date);

      const log = dbLog.findOne({
        logType: '修改暱稱',
        userId: [userId]
      });
      expect(log).to.exist();
      expect(log.data).to.eql({
        oldNickname: null,
        newNickname: '風王結界'
      });
    });

    it('should allow duplicate nicknames across different users', function() {
      const otherUserId = Accounts.createUser(pttUserFactory.build());
      nickname = '同名玩家';
      runEditUserAbout().must.not.throw();

      expect(() => {
        editUserAbout(otherUserId, { description: '', picture: null, nickname: '同名玩家' });
      }).must.not.throw();

      expect(Meteor.users.findOne(otherUserId).profile.nickname).to.equal('同名玩家');
    });

    it('should enforce 24-hour cooldown when setting a new nickname, even after clearing', function() {
      nickname = '第一暱稱';
      runEditUserAbout().must.not.throw();

      // 冷卻期間內不可直接改為其他新暱稱
      nickname = '第二暱稱';
      runEditUserAbout().must.throw(Meteor.Error);

      // 冷卻期間內仍允許僅修改個人簡介而不更動暱稱
      nickname = '第一暱稱';
      description = '只改簡介文字';
      runEditUserAbout().must.not.throw();
      expect(Meteor.users.findOne(userId).about.description).to.equal('只改簡介文字');

      // 冷卻期間內允許清空暱稱恢復預設名稱
      nickname = '';
      runEditUserAbout().must.not.throw();
      expect(Meteor.users.findOne(userId).profile.nickname).to.be.undefined();
      expect(dbUserArchive.findOne(userId).nickname).to.be.undefined();

      // 清空後在 24 小時冷卻結束前仍不可再次設定新暱稱
      nickname = '繞過冷卻測試';
      runEditUserAbout().must.throw(Meteor.Error);

      // 超過 24 小時後可再次設定新暱稱
      const pastDate = new Date(Date.now() - 86400000 - 1000);
      Meteor.users.update(userId, { $set: { 'profile.lastNicknameChangedAt': pastDate } });
      nickname = '冷卻結束新暱稱';
      runEditUserAbout().must.not.throw();
      expect(Meteor.users.findOne(userId).profile.nickname).to.equal('冷卻結束新暱稱');
    });

    it('should reject reserved names, overlong strings, brackets, and invisible chars', function() {
      nickname = '金管會';
      runEditUserAbout().must.throw(Meteor.Error, '此名稱為系統保留字，無法作為暱稱使用！ [403]');

      nickname = 'あ'.repeat(21);
      runEditUserAbout().must.throw(Meteor.Error, '暱稱不得超過 20 字！ [403]');

      nickname = '<img src=x>';
      runEditUserAbout().must.throw(Meteor.Error, '暱稱不可包含「<」、「>」、「⟨」、「⟩」等特殊符號！ [403]');

      nickname = '隱形\u200B字元';
      runEditUserAbout().must.throw(Meteor.Error, '暱稱不可包含換行、控制字元或隱藏字元！ [403]');

      nickname = '\u3164';
      runEditUserAbout().must.throw(Meteor.Error, '暱稱不可包含換行、控制字元或隱藏字元！ [403]');
    });

    it('should keep Meteor.users and dbUserArchive consistent when clear and set interleave concurrently', function(done) {
      const oldDate = new Date(Date.now() - 86400000 - 5000);
      Meteor.users.update(userId, {
        $set: {
          'profile.nickname': '舊名稱',
          'profile.lastNicknameChangedAt': oldDate
        }
      });
      dbUserArchive.update(userId, {
        $set: {
          nickname: '舊名稱',
          lastNicknameChangedAt: oldDate
        }
      });

      // 合法的最小 PNG 檔頭，供 checkImageUrl 通過圖片格式檢查
      const minimalPngBuffer = Buffer.from([
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52
      ]);

      const runConcurrentSetInFiber = Meteor.bindEnvironment(() => {
        editUserAbout(userId, {
          description: '請求B簡介',
          picture: null,
          nickname: '新名稱'
        });
      });

      let concurrentError = null;
      const imageServer = http.createServer((req, res) => {
        try {
          // 在請求 A 等待圖片驗證（Fiber 讓出）期間，請求 B 搶先完成設定「新名稱」
          runConcurrentSetInFiber();
        }
        catch (err) {
          concurrentError = err;
        }
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(minimalPngBuffer);
      });

      imageServer.listen(0, '127.0.0.1', Meteor.bindEnvironment(() => {
        const { port } = imageServer.address();
        const slowPictureUrl = `http://127.0.0.1:${port}/avatar.png`;

        try {
          // 請求 A 嘗試清除「舊名稱」並更新簡介與大頭貼
          editUserAbout(userId, {
            description: '請求A簡介',
            picture: slowPictureUrl,
            nickname: ''
          });

          expect(concurrentError).to.be.null();

          const finalUser = Meteor.users.findOne(userId);
          const finalArchive = dbUserArchive.findOne(userId);

          // 主檔與封存庫的暱稱及簡介必須完全一致，封存庫的新暱稱不可被請求 A 的 fallback 誤刪
          expect(finalUser.profile.nickname).to.equal('新名稱');
          expect(finalArchive.nickname).to.equal('新名稱');
          expect(finalUser.about.description).to.equal('請求A簡介');
          expect(finalArchive.about.description).to.equal('請求A簡介');

          const logs = dbLog.find({
            logType: '修改暱稱',
            userId: [userId]
          }).fetch();
          expect(logs).to.have.length(1);
          expect(logs[0].data).to.eql({
            oldNickname: '舊名稱',
            newNickname: '新名稱'
          });

          imageServer.close(() => {
            done();
          });
        }
        catch (err) {
          imageServer.close(() => {
            done(err);
          });
        }
      }));
    });

    it('should reject delayed stale archive writes when archive sync interleaves out of order', function() {
      const originalArchiveUpdate = dbUserArchive.update.bind(dbUserArchive);
      let didInterceptStaleWrite = false;

      sinon.stub(dbUserArchive, 'update').callsFake((...args) => {
        if (! didInterceptStaleWrite) {
          didInterceptStaleWrite = true;
          // 請求 A 已將主檔寫入 syncVersion=1（「暱稱A」），但在其寫入封存庫前暫停；
          // 此時請求 B 搶先完成主檔與封存庫更新（syncVersion=2，清除暱稱並更新簡介）
          editUserAbout(userId, {
            description: '較新請求B簡介',
            picture: null,
            nickname: ''
          });
        }

        // 隨後請求 A 恢復執行，嘗試將過期的 syncVersion=1 快照寫入封存庫
        return originalArchiveUpdate(...args);
      });

      try {
        editUserAbout(userId, {
          description: '較舊請求A簡介',
          picture: null,
          nickname: '暱稱A'
        });
      }
      finally {
        dbUserArchive.update.restore();
      }

      const finalUser = Meteor.users.findOne(userId);
      const finalArchive = dbUserArchive.findOne(userId);
      expect(finalUser.profile.syncVersion).to.equal(2);
      expect(finalArchive.syncVersion).to.equal(2);
      expect(finalUser.profile.nickname).to.be.undefined();
      expect(finalArchive.nickname).to.be.undefined();
      expect(finalUser.about.description).to.equal('較新請求B簡介');
      expect(finalArchive.about.description).to.equal('較新請求B簡介');
    });

    it('should retry CAS and log exact replaced oldNickname when another request clears nickname before update', function() {
      const expiredCooldownDate = new Date(Date.now() - 86400000 - 5000);
      Meteor.users.update(userId, {
        $set: {
          'profile.nickname': '初始暱稱',
          'profile.lastNicknameChangedAt': expiredCooldownDate
        }
      });
      dbUserArchive.update(userId, {
        $set: {
          nickname: '初始暱稱',
          lastNicknameChangedAt: expiredCooldownDate
        }
      });

      const originalUsersUpdate = Meteor.users.update.bind(Meteor.users);
      let didInterceptFirstCas = false;

      sinon.stub(Meteor.users, 'update').callsFake((...args) => {
        if (! didInterceptFirstCas) {
          didInterceptFirstCas = true;
          // 在設定「最終新暱稱」讀取到「初始暱稱」之後、執行主檔條件更新之前，另一請求搶先清除暱稱
          editUserAbout(userId, {
            description: '搶先清空簡介',
            picture: null,
            nickname: ''
          });
        }

        return originalUsersUpdate(...args);
      });

      try {
        editUserAbout(userId, {
          description: '最終簡介',
          picture: null,
          nickname: '最終新暱稱'
        });
      }
      finally {
        Meteor.users.update.restore();
      }

      const finalUser = Meteor.users.findOne(userId);
      const finalArchive = dbUserArchive.findOne(userId);
      expect(finalUser.profile.nickname).to.equal('最終新暱稱');
      expect(finalArchive.nickname).to.equal('最終新暱稱');
      expect(finalUser.profile.syncVersion).to.equal(2);
      expect(finalArchive.syncVersion).to.equal(2);

      const logs = dbLog.find({
        logType: '修改暱稱',
        userId: [userId]
      }).fetch();
      expect(logs).to.have.length(2);
      expect(logs[0].data).to.eql({
        oldNickname: '初始暱稱',
        newNickname: null
      });
      expect(logs[1].data).to.eql({
        oldNickname: null,
        newNickname: '最終新暱稱'
      });
    });
  });
});
