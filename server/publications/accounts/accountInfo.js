import { Meteor } from 'meteor/meteor';
import { check } from 'meteor/check';

import { limitSubscription } from '/server/imports/utils/rateLimit';
import { debug } from '/server/imports/utils/debug';
import { publishWithTransformation } from '/server/imports/utils/publishWithTransformation';
import { getViewer, maskUserFields } from '/server/imports/utils/privacy';

Meteor.publish('accountInfo', function(userId) {
  debug.log('publish accountInfo', userId);
  check(userId, String);

  const viewer = getViewer(this.userId);

  publishWithTransformation(this, {
    collection: 'users',
    cursor: Meteor.users.find(userId, {
      fields: {
        'services.google.email': 1,
        'status.lastLogin.date': 1,
        'status.lastLogin.ipAddr': 1,
        username: 1,
        profile: 1,
        about: 1,
        createdAt: 1
      }
    }),
    transform: (fields) => {
      return maskUserFields(fields, { viewer, userId });
    }
  });

  this.ready();
});
// 一分鐘最多20次
limitSubscription('accountInfo');
