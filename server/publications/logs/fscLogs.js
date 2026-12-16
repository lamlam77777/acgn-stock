import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';
import { Counts } from 'meteor/tmeasday:publish-counts';

import { limitSubscription } from '/server/imports/utils/rateLimit';
import { dbLog, fscLogTypeList } from '/db/dbLog';
import { debug } from '/server/imports/utils/debug';
import { publishWithTransformation } from '/server/imports/utils/publishWithTransformation';
import { getViewer, maskLogFields } from '/server/imports/utils/privacy';

Meteor.publish('fscLogs', function({ offset }) {
  debug.log('publish fscLogs', { offset });
  check(offset, Match.Integer);

  const filter = {
    logType: { $in: fscLogTypeList }
  };

  Counts.publish(this, 'fscLogs', dbLog.find(filter, { fields: { _id: 1 } }), { noReady: true });

  const viewer = getViewer(this.userId);

  publishWithTransformation(this, {
    collection: 'log',
    cursor: dbLog.find(filter, {
      sort: { createdAt: -1 },
      skip: offset,
      limit: Meteor.settings.public.dataNumberPerPage.fscLogs,
      disableOplog: true
    }),
    transform: (fields) => {
      return maskLogFields(fields, { viewer });
    }
  });

  this.ready();
});

// 一分鐘最多20次
limitSubscription('fscLogs');
