import crypto from 'crypto';
import { Meteor } from 'meteor/meteor';
import { Random } from 'meteor/random';
import { Accounts } from 'meteor/accounts-base';

import { canViewPrivateDataOf } from '/db/users';

// 隱私資料（IP、Email）在送往客戶端前以 HMAC 雜湊處理，資料庫內的原始資料不做任何變動。
// 金鑰設定於 Meteor.settings.private.privacyHashSecret，所有程序必須使用同一把金鑰，
// 才能讓同一筆資料在任何地方都得到相同的雜湊值（例如金管會比對「同 IP」）。
const hashSecret = (() => {
  const secret = Meteor.settings.private && Meteor.settings.private.privacyHashSecret;
  if (secret) {
    return secret;
  }

  console.error('[privacy] Meteor.settings.private.privacyHashSecret 未設定！改用暫時性的隨機金鑰，各程序間的雜湊值將不一致。');

  return Random.secret();
})();

const hashLength = 10;

export function hashText(text) {
  return crypto.createHmac('sha256', hashSecret).update(String(text)).digest('hex').slice(0, hashLength);
}

export function maskIpAddr(ipAddr) {
  return ipAddr ? hashText(`ip:${ipAddr}`) : ipAddr;
}

// 將 email 的帳號部分換成雜湊值並保留網域，例如 abc@gmail.com -> 1a2b3c4d5e@gmail.com
export function maskEmail(email) {
  if (! email) {
    return email;
  }

  const atIndex = email.lastIndexOf('@');
  const hash = hashText(`email:${email.toLowerCase()}`);

  return atIndex < 0 ? hash : `${hash}${email.slice(atIndex)}`;
}

// Google 帳號的使用者名稱即為 email
export function maskUserName(name, validateType) {
  return validateType === 'Google' ? maskEmail(name) : name;
}

export function getViewer(viewerId) {
  return viewerId ? Meteor.users.findOne(viewerId, { fields: { 'profile.roles': 1 } }) : null;
}

export function getViewerByLoginToken(loginToken) {
  if (! loginToken || typeof loginToken !== 'string') {
    return null;
  }

  return Meteor.users.findOne({
    'services.resume.loginTokens.hashedToken': Accounts._hashLoginToken(loginToken)
  }, {
    fields: { 'profile.roles': 1 }
  });
}

// 處理 Meteor.users 的發布欄位（fields 可能只含部分頂層欄位）
export function maskUserFields(fields, { viewer, userId }) {
  if (canViewPrivateDataOf(viewer, userId)) {
    return fields;
  }

  const result = { ...fields };

  if (fields.services && fields.services.google && fields.services.google.email) {
    result.services = {
      ...fields.services,
      google: { ...fields.services.google, email: maskEmail(fields.services.google.email) }
    };
  }

  if (fields.status && fields.status.lastLogin && fields.status.lastLogin.ipAddr) {
    result.status = {
      ...fields.status,
      lastLogin: { ...fields.status.lastLogin, ipAddr: maskIpAddr(fields.status.lastLogin.ipAddr) }
    };
  }

  if (fields.profile && fields.profile.name) {
    result.profile = {
      ...fields.profile,
      name: maskUserName(fields.profile.name, fields.profile.validateType)
    };
  }

  return result;
}

// 取得紀錄中 IP 所屬的使用者：登入紀錄為 userId[0]，舉報違規為被舉報者 userId[1]
function getIpAddrOwner({ logType, userId }) {
  if (! userId) {
    return null;
  }

  return logType === '登入紀錄' ? userId[0] : userId[1];
}

// 處理 dbLog 的發布欄位
export function maskLogFields(fields, { viewer }) {
  if (! fields.data || ! fields.data.ipAddr) {
    return fields;
  }

  if (canViewPrivateDataOf(viewer, getIpAddrOwner(fields))) {
    return fields;
  }

  return {
    ...fields,
    data: { ...fields.data, ipAddr: maskIpAddr(fields.data.ipAddr) }
  };
}
