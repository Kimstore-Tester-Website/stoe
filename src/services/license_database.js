
const LicenseEntitlement = require('../models/license_entitlement')
const ScriptAccess = require('../models/script_access')
const LicenseTransferPayment = require('../models/license_transfer_payment')

async function initializeLicenseDatabase() {
    for (const legacyIndex of ['uniq_script_hwid_per_product', 'idx_active_hwid_count']) {
        try {
            await ScriptAccess.collection.dropIndex(legacyIndex)
            console.log(`[DB] Removed legacy index: ${legacyIndex}`)
        } catch (error) {
            if (![26, 27].includes(error?.code)) throw error
        }
    }

    await LicenseEntitlement.createIndexes()
    console.log('[DB] License Identity lifetime entitlement indexes ready')

    await ScriptAccess.createIndexes()
    console.log('[DB] Script access and License Identity uniqueness indexes ready')

    await LicenseTransferPayment.createIndexes()
    console.log('[DB] License Identity change payment idempotency indexes ready')
}

module.exports = initializeLicenseDatabase
