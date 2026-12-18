
const mongoose = require('mongoose')

const scriptAccessSchema = new mongoose.Schema({
    discordId: {
        type: String,
        required: true,
        immutable: true,
        trim: true,
    },

    productId: {
        type: String,
        required: true,
        immutable: true,
        lowercase: true,
        trim: true,
    },

    licenseIdentity: {
        type: String,
        default: null,
        match: /^[0-9a-f]{64}$/,
    },

    originalPurchasePriceIDR: {
        type: Number,
        required: true,
        immutable: true,
        min: 1,
    },

    originalPurchaseTransactionId: {
        type: String,
        required: true,
        immutable: true,
        trim: true,
    },

    originalPurchaseAt: {
        type: Date,
        required: true,
        immutable: true,
    },

    boundAt: {
        type: Date,
        default: null,
    },

    lastChangedAt: {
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
    collection: 'script_accesses',
})

scriptAccessSchema.index(
    { discordId: 1, productId: 1 },
    {
        unique: true,
        name: 'uniq_script_access_discord_product',
    }
)

scriptAccessSchema.index(
    { productId: 1, licenseIdentity: 1 },
    {
        unique: true,
        name: 'uniq_script_license_identity_per_product',
        partialFilterExpression: {
            licenseIdentity: { $type: 'string' },
        },
    }
)


scriptAccessSchema.index(
    { licenseIdentity: 1 },
    {
        name: 'idx_active_license_identity_count',
        partialFilterExpression: {
            licenseIdentity: { $type: 'string' },
        },
    }
)

scriptAccessSchema.pre('validate', function (next) {
    if (this.licenseIdentity == null) {
        this.licenseIdentity = null
    } else if (typeof this.licenseIdentity !== 'string' || !/^[0-9a-f]{64}$/.test(this.licenseIdentity)) {
        this.invalidate('licenseIdentity', 'License Identity must be a lowercase 64-character SHA-256 hex digest.')
    }
    next()
})

scriptAccessSchema.pre('save', function (next) {
    this.updatedAt = new Date()
    next()
})

module.exports = mongoose.model('ScriptAccess', scriptAccessSchema)
