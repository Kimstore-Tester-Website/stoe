const mongoose = require('mongoose')

const licenseEntitlementSchema = new mongoose.Schema({
    discordId: {
        type: String,
        required: true,
        immutable: true,
    },

    freeAddUsed: {
        type: Boolean,
        default: false,
    },

    freeAddUsedAt: {
        type: Date,
        default: null,
    },

    createdAt: {
        type: Date,
        default: Date.now,
        immutable: true,
    },

    updatedAt: {
        type: Date,
        default: Date.now,
    },
}, {
    versionKey: false,
    collection: 'license_entitlements',
})

licenseEntitlementSchema.index(
    { discordId: 1 },
    {
        unique: true,
        name: 'uniq_license_entitlement_discord',
    }
)

licenseEntitlementSchema.pre('save', function (next) {
    this.updatedAt = new Date()
    next()
})

module.exports = mongoose.model('LicenseEntitlement', licenseEntitlementSchema)