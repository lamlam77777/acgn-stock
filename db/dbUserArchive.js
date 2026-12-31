import { Meteor } from 'meteor/meteor';
import { Mongo } from 'meteor/mongo';
import { Match } from 'meteor/check';
import SimpleSchema from 'simpl-schema';

import { NICKNAME_MAX_LENGTH } from '/common/imports/utils/nickname';
import { banTypeList, userRoleMap, userAboutSchema } from './users';

// 使用者保管庫
export const dbUserArchive = new Mongo.Collection('userArchive');

const schema = new SimpleSchema({
  // 保管狀態
  status: {
    type: String,
    allowedValues: ['archived', 'registered']
  },
  // 使用者原始認證帳號名稱(如驗證來源為Google，則保存Email)
  name: {
    type: String
  },
  // 使用者自訂暱稱
  nickname: {
    type: String,
    min: 1,
    max: NICKNAME_MAX_LENGTH,
    optional: true
  },
  // 最後一次設定自訂暱稱的時間
  lastNicknameChangedAt: {
    type: Date,
    optional: true
  },
  // 跨集合／換季封存欄位（簡介、暱稱、身份組、禁令、聖晶石）同步版本號
  syncVersion: {
    type: SimpleSchema.Integer,
    min: 0,
    optional: true
  },
  // 帳號驗證來源
  validateType: {
    type: String,
    allowedValues: ['Google', 'PTT', 'Bahamut']
  },
  // google帳號要取得暱稱時需使用的access token
  accessToken: {
    type: String,
    optional: true
  },
  // 聖晶石數量
  saintStones: {
    type: SimpleSchema.Integer,
    min: 0,
    defaultValue: 0
  },
  about: {
    type: userAboutSchema,
    defaultValue: { description: '' }
  },
  // 被禁止的權限
  ban: {
    type: Array,
    defaultValue: []
  },
  'ban.$': {
    type: new Match.OneOf(...banTypeList)
  },
  // 使用者的系統權限組
  roles: {
    type: Array,
    defaultValue: []
  },
  'roles.$': {
    type: String,
    allowedValues: Object.keys(userRoleMap)
  }
});
dbUserArchive.attachSchema(schema);

dbUserArchive.findByIdOrThrow = function(id, options) {
  const result = this.findOne(id, options);
  if (! result) {
    throw new Meteor.Error(404, `找不到識別碼為「${id}」的使用者封存資料！`);
  }

  return result;
};
