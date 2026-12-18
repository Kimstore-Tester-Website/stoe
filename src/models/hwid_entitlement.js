const mongoose = require('mongoose')

const hwidEntitlementSchema = new mongoose.Schema({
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
    collection: 'hwid_entitlements',
})

hwidEntitlementSchema.index(
    { discordId: 1 },
    {
        unique: true,
        name: 'uniq_hwid_entitlement_discord',
    }
)

hwidEntitlementSchema.pre('save', function (next) {
    this.updatedAt = new Date()
    next()
})

module.exports = mongoose.model('HwidEntitlement', hwidEntitlementSchema)