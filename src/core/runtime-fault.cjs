'use strict';
function summarizeRuntimeFault(value) {
  const serviceCodes = [];
  const text = [], types = [], seen = new Set(), recognizedFields = new Set();
  let textBytes = 0, nodes = 0, parsedStrings = 0;
  const kind = input => input === null ? 'null' : Array.isArray(input) ? 'array' : typeof input;
  const inputKinds = (Array.isArray(value) ? value.slice(0, 8) : [value]).map(kind);
  function addText(input) {
    const remaining = 65536 - textBytes;
    if (remaining <= 0) return;
    const selected = input.slice(0, Math.min(16384, remaining));
    text.push(selected); textBytes += selected.length;
    if (parsedStrings >= 8) return;
    const start = selected.search(/[\[{]/);
    if (start < 0) return;
    try {
      const decoded = JSON.parse(selected.slice(start));
      if (decoded && typeof decoded === 'object') { parsedStrings++; visit(decoded, 1); }
    } catch {}
  }
  function read(object, key) { try { return object[key]; } catch { return undefined; } }
  function addType(name) {
    if (typeof name === 'string' && (name === 'Error' || name === 'initGraphqlClient' || /^[A-Z][A-Za-z]{1,60}(?:Error|Exception)$/.test(name)) && !types.includes(name)) types.push(name);
  }
  function visit(error, depth) {
    if (depth > 7 || error == null || ++nodes > 128) return;
    if (typeof error === 'string') { addText(error); return; }
    if (typeof error !== 'object' || seen.has(error)) return;
    seen.add(error);
    if (Array.isArray(error)) { for (const item of error.slice(0, 8)) visit(item, depth + 1); return; }
    for (const key of ['name', 'type', 'code']) {
      const name = read(error, key);
      if (name !== undefined) recognizedFields.add(key);
      addType(name);
    }
    for (const key of ['mslCode','errorcode','errorCode','code','displayCode','reportingCode']) {
      const code = read(error,key);
      if ((Number.isSafeInteger(code) && code >= 0 && code <= 999999999) || (typeof code === 'string' && /^(?:[0-9]{1,9}|(?:tvq|ui|nw|m|s|u|PBCS)[a-z0-9]*-[a-z0-9-]{1,32})$/i.test(code))) {
        if (!serviceCodes.includes(code)) serviceCodes.push(code);
      }
    }
    for (const key of ['stack', 'message', 'innerError', 'cause', 'error', 'debug', 'nativeError', 'errors']) {
      const field = read(error, key);
      if (field !== undefined) recognizedFields.add(key);
      visit(field, depth + 1);
    }
  }
  visit(value, 0);
  const combined = text.join('\n');
  const type = /\b(TypeError|ReferenceError|RangeError|SyntaxError)\b/.exec(combined);
  const frames = [...combined.matchAll(/((?:darwinBootstrap|darwinMain|nrdjs|tvui\.foundation|urql|route\.)[A-Za-z0-9._-]*(?:\.js)?):(\d+):(\d+)/g)].slice(0, 8).map(match => ({ script: match[1], line: Number(match[2]), column: Number(match[3]) }));
  const property = /Cannot read properties of (?:undefined|null) \(reading '([A-Za-z_$][\w$]{0,40})'\)/.exec(combined);
  const method = /\b([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*){0,6}) is not a function/.exec(combined);
  const missingMethod = method && method[1].length < 81 ? method[1] : undefined;
  const faultType = type ? type[1] : types.find(name => /^(?:Type|Reference|Range|Syntax|URI|Eval|Aggregate)Error$/.test(name)) || 'Error';
  const policyDenied = /Playback not permitted by Content Usage Policies|manifest\/playapi-445/.test(combined);
  const validation = Array.isArray(value) && value[1] === 'NRDP_BUILD_VALIDATION' && value[2] === 'nrdp_build_validation';
  const validationErrors = validation ? read(read(value[0], 'errors') || {}, 'buildID') : undefined;
  const validationOptions = validation ? read(read(value[0], 'errors') || {}, 'envAndCmdLine') : undefined;
  return { ...(policyDenied ? {policyDenied:true, policyCode:'PBCS-445'} : {}), ...(serviceCodes.length ? {serviceCodes:serviceCodes.slice(0,8)} : {}), type: faultType, types: types.slice(0, 8), frames, ...(property ? { missingProperty: property[1] } : {}), ...(missingMethod ? { missingMethod } : {}), actionable: faultType !== 'Error' || types.some(name => name !== 'Error') || frames.length > 0 || !!property || !!missingMethod, inputKinds, recognizedFields: [...recognizedFields].sort(), ...(validation ? { diagnostic: 'nrdp-build-validation', validationCounts: { buildID: Array.isArray(validationErrors) ? validationErrors.length : null, envAndCmdLine: Array.isArray(validationOptions) ? validationOptions.length : null } } : {}) };
}
module.exports = { summarizeRuntimeFault };
