'use strict';
class AppError extends Error {
  constructor(code, message, cause) { super(message, { cause }); this.name = 'AppError'; this.code = code; }
}
function fail(code, message) { throw new AppError(code, message); }
module.exports = { AppError, fail };
