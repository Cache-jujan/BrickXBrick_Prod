// settingsAudit.js: every change to a value in system_settings leaves one audit row per changed key.
//
//   saveSettingsWithAudit(client, user, keys, save)
//     client  the transaction client (withTransaction)
//     keys    the settingKey values `save` may write
//     save    async (client) => void, does the INSERT/UPDATE
//
// It reads the stored values of `keys` before and after `save`, and writes an audit row for each key
// whose value changed: entityType 'Setting', field = the key, oldValue, newValue. entityId stays NULL
// (it is a UUID column, and a setting has no id; the key is in `field`). Saving the same value again
// writes nothing.
const { recordAudits, auditValue } = require("./audit");

async function readSettings(client, keys) {
  const r = await client.query(
    "SELECT settingKey AS key, settingValue AS value FROM system_settings WHERE settingKey = ANY($1::text[])",
    [keys]
  );
  return new Map((r.rows || []).map((row) => [row.key, row.value]));
}

async function saveSettingsWithAudit(client, user, keys, save) {
  const before = await readSettings(client, keys);
  await save(client);
  const after = await readSettings(client, keys);
  const events = [];
  for (const key of keys) {
    const oldValue = auditValue(before.get(key));
    const newValue = auditValue(after.get(key));
    if (oldValue === newValue) continue;
    events.push({ actor: user, action: "setting_changed", entityType: "Setting", field: key, oldValue, newValue });
  }
  if (events.length) await recordAudits(client, events);
  return events.length;
}

module.exports = { saveSettingsWithAudit };
