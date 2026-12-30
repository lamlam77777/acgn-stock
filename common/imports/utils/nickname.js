import { Meteor } from 'meteor/meteor';

export const NICKNAME_MAX_LENGTH = 20;

export const RESERVED_NICKNAMES = [
  '無',
  '系統',
  '金管會',
  '!none',
  '!system',
  '!fsc',
  '!all'
];

const FORBIDDEN_BRACKET_REGEX = /[<>⟨⟩]/;

// 完整涵蓋 Unicode 控制字元 (Cc)、格式字元 (Cf)、行／段落分隔符 (Zl/Zp)、盲文空白 (U+2800)
// 與全部 17 段 Unicode Default_Ignorable_Code_Point 範圍（含 U+00AD Soft Hyphen 及輔助平面 Tags / Variation Selectors），
// 以純數值區間實作而不依賴新版 ES2018 Unicode Property Escapes 正規表示式，確保舊版執行環境相容性。
function isControlOrInvisibleCodePoint(codePoint) {
  return (
    codePoint <= 0x001F ||
    (codePoint >= 0x007F && codePoint <= 0x009F) ||
    codePoint === 0x00AD ||
    codePoint === 0x034F ||
    (codePoint >= 0x0600 && codePoint <= 0x0605) ||
    codePoint === 0x061C ||
    codePoint === 0x06DD ||
    codePoint === 0x070F ||
    (codePoint >= 0x0890 && codePoint <= 0x0891) ||
    codePoint === 0x08E2 ||
    (codePoint >= 0x115F && codePoint <= 0x1160) ||
    (codePoint >= 0x17B4 && codePoint <= 0x17B5) ||
    (codePoint >= 0x180B && codePoint <= 0x180F) ||
    (codePoint >= 0x200B && codePoint <= 0x200F) ||
    (codePoint >= 0x2028 && codePoint <= 0x202F) ||
    (codePoint >= 0x2060 && codePoint <= 0x206F) ||
    codePoint === 0x2800 ||
    codePoint === 0x3164 ||
    (codePoint >= 0xFE00 && codePoint <= 0xFE0F) ||
    codePoint === 0xFEFF ||
    codePoint === 0xFFA0 ||
    (codePoint >= 0xFFF0 && codePoint <= 0xFFFF) ||
    codePoint === 0x110BD ||
    codePoint === 0x110CD ||
    (codePoint >= 0x13430 && codePoint <= 0x1343F) ||
    (codePoint >= 0x1BCA0 && codePoint <= 0x1BCA3) ||
    (codePoint >= 0x1D173 && codePoint <= 0x1D17A) ||
    (codePoint >= 0xE0000 && codePoint <= 0xE0FFF)
  );
}

function hasControlInvisibleOrLoneSurrogateChar(str) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);

    // 檢查 UTF-16 代理對：攔截孤立的高／低代理碼元，並還原完整碼點以攔截輔助平面隱藏字元，同時放行合法 Emoji／擴展漢字
    if (code >= 0xD800 && code <= 0xDBFF) {
      const nextCode = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (nextCode < 0xDC00 || nextCode > 0xDFFF) {
        return true;
      }
      const codePoint = (code - 0xD800) * 0x400 + (nextCode - 0xDC00) + 0x10000;
      if (isControlOrInvisibleCodePoint(codePoint)) {
        return true;
      }
      i += 1;
    }
    else if (code >= 0xDC00 && code <= 0xDFFF) {
      return true;
    }
    else if (isControlOrInvisibleCodePoint(code)) {
      return true;
    }
  }

  return false;
}

export function normalizeNickname(rawNickname) {
  if (rawNickname === null || rawNickname === undefined) {
    return null;
  }

  if (typeof rawNickname !== 'string') {
    return rawNickname;
  }

  const trimmed = rawNickname.trim();

  return trimmed.length > 0 ? trimmed : null;
}

export function validateNickname(rawNickname) {
  if (rawNickname !== null && rawNickname !== undefined && typeof rawNickname !== 'string') {
    return '暱稱格式錯誤！';
  }

  if (typeof rawNickname === 'string' && hasControlInvisibleOrLoneSurrogateChar(rawNickname)) {
    return '暱稱不可包含換行、控制字元或隱藏字元！';
  }

  const nickname = normalizeNickname(rawNickname);
  if (nickname === null) {
    return null;
  }

  if (nickname.length > NICKNAME_MAX_LENGTH) {
    return `暱稱不得超過 ${NICKNAME_MAX_LENGTH} 字！`;
  }

  if (FORBIDDEN_BRACKET_REGEX.test(nickname)) {
    return '暱稱不可包含「<」、「>」、「⟨」、「⟩」等特殊符號！';
  }

  const lowerNickname = nickname.toLowerCase();
  const compactLowerNickname = lowerNickname.replace(/\s+/g, '');
  const isReserved = RESERVED_NICKNAMES.some((reserved) => {
    const lowerReserved = reserved.toLowerCase();

    return lowerReserved === lowerNickname || lowerReserved === compactLowerNickname;
  });

  if (isReserved) {
    return '此名稱為系統保留字，無法作為暱稱使用！';
  }

  return null;
}

export function validateAndNormalizeNicknameOrThrow(rawNickname) {
  const errorMessage = validateNickname(rawNickname);
  if (errorMessage) {
    throw new Meteor.Error(403, errorMessage);
  }

  return normalizeNickname(rawNickname);
}

export function getUserDisplayName(profile) {
  if (! profile) {
    return '';
  }

  return profile.nickname || profile.name || '';
}
