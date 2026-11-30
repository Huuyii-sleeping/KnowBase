const assert = require('node:assert/strict');

function requireFlash(model) {
  assert.equal(
    model,
    'deepseek-flash',
    'DeepSeek evaluation permits only deepseek-flash; Pro and other aliases are disabled',
  );
  return model;
}
module.exports = { requireFlash };
