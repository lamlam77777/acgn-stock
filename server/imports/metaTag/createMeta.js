import { _ } from 'meteor/underscore';

function escapeMetaAttr(value) {
  if (value === null || value === undefined) {
    return '';
  }

  return _.escape(String(value));
}

export function createMetaProperty(property, content) {
  return `<meta property="${escapeMetaAttr(property)}" content="${escapeMetaAttr(content)}" />`;
}

export function createMetaName(name, content) {
  return `<meta name="${escapeMetaAttr(name)}" content="${escapeMetaAttr(content)}" />`;
}
