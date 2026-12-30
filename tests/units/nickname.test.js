import test from 'tape';
import { Meteor } from 'meteor/meteor';
import {
  NICKNAME_MAX_LENGTH,
  normalizeNickname,
  validateNickname,
  validateAndNormalizeNicknameOrThrow,
  getUserDisplayName
} from '/common/imports/utils/nickname';

test('nickname normalization and validation test', function(t) {
  t.equal(normalizeNickname(null), null, 'null normalizes to null');
  t.equal(normalizeNickname(undefined), null, 'undefined normalizes to null');
  t.equal(normalizeNickname('   '), null, 'whitespace-only string normalizes to null');
  t.equal(normalizeNickname('  星爆氣流斬  '), '星爆氣流斬', 'trims surrounding spaces');

  t.equal(validateNickname(''), null, 'empty string is valid for clearing nickname');
  t.equal(validateNickname('正常暱稱_123'), null, 'normal nickname within 20 chars is valid');
  t.equal(validateNickname('桐人🐱'), null, 'valid surrogate-pair emoji is allowed');
  t.equal(validateNickname('桐人 亞絲娜'), null, 'normal space between non-reserved words is allowed');
  t.equal(validateNickname('あ'.repeat(NICKNAME_MAX_LENGTH)), null, '20-char nickname is valid');
  t.ok(validateNickname('あ'.repeat(NICKNAME_MAX_LENGTH + 1)), '21-char nickname is rejected');

  t.ok(validateNickname('金管會'), 'reserved system name 金管會 is rejected');
  t.ok(validateNickname('系統'), 'reserved system name 系統 is rejected');
  t.ok(validateNickname('!FSC'), 'case-insensitive !FSC is rejected');
  t.ok(validateNickname('金管\u00AD會'), 'U+00AD soft hyphen reserved-word bypass attempt is rejected');
  t.ok(validateNickname('金管\uFE00會'), 'U+FE00 variation selector reserved-word bypass attempt is rejected');
  t.ok(validateNickname('金管\u180B會'), 'U+180B Mongolian variation selector bypass attempt is rejected');
  t.ok(validateNickname('金管\uDB40\uDC20會'), 'supplementary-plane U+E0020 tag character bypass attempt is rejected');
  t.ok(validateNickname('金管\uDB40\uDD00會'), 'supplementary-plane U+E0100 variation selector bypass attempt is rejected');
  t.ok(validateNickname('金 管 會'), 'space-separated reserved name 金 管 會 is rejected');
  t.ok(validateNickname('金\u3000管\u3000會'), 'ideographic-space-separated reserved name is rejected');

  t.ok(validateNickname('<script>'), 'angle brackets are rejected');
  t.ok(validateNickname('⟨PTT⟩test'), 'validateType brackets are rejected');
  t.ok(validateNickname('line1\nline2'), 'newline control character is rejected');
  t.ok(validateNickname('zero\u200Bwidth'), 'zero-width character is rejected');
  t.ok(validateNickname('\u3164'), 'Hangul filler blank character is rejected');
  t.ok(validateNickname('\u2800'), 'Braille blank character is rejected');
  t.ok(validateNickname('bad\uD800'), 'lone high surrogate is rejected');
  t.ok(validateNickname('bad\uDC00'), 'lone low surrogate is rejected');

  t.equal(validateAndNormalizeNicknameOrThrow('  桐人  '), '桐人', 'returns trimmed valid nickname');
  t.throws(function() {
    validateAndNormalizeNicknameOrThrow('<img onerror=1>');
  }, Meteor.Error, 'throws Meteor.Error on invalid nickname');

  t.equal(getUserDisplayName({ name: 'pttUser', nickname: '自訂暱稱' }), '自訂暱稱', 'prefers custom nickname');
  t.equal(getUserDisplayName({ name: 'pttUser' }), 'pttUser', 'falls back to account name');
  t.equal(getUserDisplayName({ roles: ['fscMember'] }), '', 'returns empty string when partial profile lacks name');

  t.end();
});
