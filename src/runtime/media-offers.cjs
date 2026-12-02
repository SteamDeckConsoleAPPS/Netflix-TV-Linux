'use strict';
const OFFER_ANCHOR = 'var q=l?l.getLdlResolutionLimit():void 0;';
const SELECTION_ANCHOR = 'var o=eF(a,n),u=!1,l=null==o?void 0:o.profile;';
function instrumentMediaOffers(source) {
  if (source.split(OFFER_ANCHOR).length !== 2) return source;
  return source.replace(OFFER_ANCHOR, 'try{globalThis.__recordPlaybackRepresentations(e.video_tracks)}catch(__q){};' + OFFER_ANCHOR);
}
function instrumentMediaSelection(source) {
  if (source.split(SELECTION_ANCHOR).length !== 2) return source;
  return source.replace(SELECTION_ANCHOR, SELECTION_ANCHOR + 'try{globalThis.__recordPlaybackSelection(o)}catch(__q){};');
}
module.exports = { instrumentMediaOffers, instrumentMediaSelection };
