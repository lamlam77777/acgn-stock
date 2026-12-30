import SimpleSchema from 'simpl-schema';
import { $ } from 'meteor/jquery';
import { _ } from 'meteor/underscore';
import { Meteor } from 'meteor/meteor';
import { Template } from 'meteor/templating';
import { FlowRouter } from 'meteor/kadira:flow-router';
import { ReactiveVar } from 'meteor/reactive-var';

import { normalizeNickname, validateNickname } from '/common/imports/utils/nickname';
import { inheritUtilForm } from '../utils/form';
import { invalidateUserInfoCache } from '../utils/populateUserLink';
import { bigPicturePreviewModal } from '../layout/bigPicturePreviewModal';

const DEFAULT_NICKNAME_COOLDOWN_MS = 86400000;

const previewPictureType = new ReactiveVar('');
inheritUtilForm(Template.accountAboutEditForm);

function getRemainingCooldownMinutes(lastNicknameChangedAt) {
  if (! lastNicknameChangedAt) {
    return 0;
  }
  const cooldownMs = (Meteor.settings.public && Meteor.settings.public.minIntervalTimeBetweenNicknameChanges) || DEFAULT_NICKNAME_COOLDOWN_MS;
  const elapsedMs = Date.now() - lastNicknameChangedAt.getTime();
  if (elapsedMs >= cooldownMs) {
    return 0;
  }

  return Math.ceil((cooldownMs - elapsedMs) / 60000);
}

function formatCooldownText(remainingMinutes) {
  return remainingMinutes >= 60
    ? `${Math.ceil(remainingMinutes / 60)} 小時`
    : `${remainingMinutes} 分鐘`;
}

Template.accountAboutEditForm.onCreated(function() {
  const syncInputsToModel = () => {
    const nextModel = { ...this.model.get() };
    this.$('[name]').each((index, elem) => {
      const $elem = $(elem);
      const fieldName = $elem.attr('name');
      if (fieldName) {
        nextModel[fieldName] = $elem.val();
      }
    });
    this.model.set(nextModel);

    return nextModel;
  };

  this.validateModel = () => {
    return validateAboutModel(syncInputsToModel());
  };
  this.saveModel = () => {
    saveAboutModel(this.model.get());
  };
  this.model.set({ ...(this.data || {}) });
});

Template.accountAboutEditForm.onRendered(function() {
  this.model.set({ ...(this.data || {}) });
});

function validateAboutModel(model) {
  const error = {};
  const oldNickname = normalizeNickname(model.initialNickname);
  const newNickname = normalizeNickname(model.nickname);

  const nicknameError = validateNickname(model.nickname);
  if (nicknameError) {
    error.nickname = nicknameError;
  }
  else if (newNickname !== null && newNickname !== oldNickname) {
    const remainingMinutes = getRemainingCooldownMinutes(model.lastNicknameChangedAt);
    if (remainingMinutes > 0) {
      error.nickname = `距離上次修改暱稱尚未滿冷卻時間，請再等待約 ${formatCooldownText(remainingMinutes)}！`;
    }
  }

  if (model.picture) {
    if (! SimpleSchema.RegEx.Url.test(model.picture)) {
      error.picture = '連結格式錯誤！';
    }
  }

  if (model.description && model.description.length > 300) {
    error.description = '介紹文字過多！';
  }

  if (_.size(error) > 0) {
    return error;
  }
}

function saveAboutModel(model) {
  const submitData = {
    picture: null,
    ..._.pick(model, 'picture', 'description'),
    nickname: normalizeNickname(model.nickname)
  };
  Meteor.customCall('editUserAbout', submitData, (error) => {
    if (! error) {
      invalidateUserInfoCache(model._id);
      const path = FlowRouter.path('accountInfo', { userId: model._id });
      FlowRouter.go(path);
    }
  });
}

Template.accountAboutEditForm.events({
  'click [data-preview]'(event, templateInstance) {
    const type = $(event.currentTarget).attr('data-preview');
    if (type === previewPictureType.get()) {
      previewPictureType.set('');
    }
    else {
      previewPictureType.set(type);

      if (type === 'picture') {
        bigPicturePreviewModal.show({
          'src': templateInstance.model.get().picture,
          'switch': previewPictureType
        });
      }
    }
  },
  reset(event, templateInstance) {
    event.preventDefault();
    const initialModel = { ...(templateInstance.data || {}) };
    templateInstance.model.set(initialModel);
    templateInstance.$('[name]').each((index, elem) => {
      const $elem = $(elem);
      const fieldName = $elem.attr('name');
      if (fieldName) {
        $elem.val(initialModel[fieldName] || '');
      }
    });
  }
});

Template.accountAboutEditForm.helpers({
  isPreview(pictureType) {
    return previewPictureType.get() === pictureType;
  },
  getAccountHref(userId) {
    return FlowRouter.path('accountInfo', { userId });
  },
  nicknameCooldownHint() {
    const remainingMinutes = getRemainingCooldownMinutes(this.lastNicknameChangedAt);
    if (remainingMinutes <= 0) {
      return '';
    }

    return `目前處於暱稱修改冷卻期，約再等待 ${formatCooldownText(remainingMinutes)} 後可設定新暱稱（仍可隨時清空恢復預設名稱）。`;
  }
});
