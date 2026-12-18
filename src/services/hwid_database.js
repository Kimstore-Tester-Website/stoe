
const HwidEntitlement = require('../models/hwid_entitlement')
const ScriptAccess = require('../models/script_access')
const HwidChangePayment = require('../models/hwid_change_payment')

async function initializeHwidDatabase() {
    await HwidEntitlement.createIndexes()
    console.log('[DB] HWID lifetime entitlement indexes ready')

    await ScriptAccess.createIndexes()
    console.log('[DB] Script access and HWID uniqueness indexes ready')

    await HwidChangePayment.createIndexes()
    console.log('[DB] HWID change payment idempotency indexes ready')
}

module.exports = initializeHwidDatabase
