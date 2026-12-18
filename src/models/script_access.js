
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

    hwid: {
        type: String,
        default: null,
        trim: true,
    },

    hwidNormalized: {
        type: String,
        default: null,
        lowercase: true,
        trim: true,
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
    { productId: 1, hwidNormalized: 1 },
    {
        unique: true,
        name: 'uniq_script_hwid_per_product',
        partialFilterExpression: {
            hwidNormalized: { $type: 'string' },
        },
    }
)


scriptAccessSchema.index(
    { hwidNormalized: 1 },
    {
        name: 'idx_active_hwid_count',
        partialFilterExpression: {
            hwidNormalized: { $type: 'string' },
        },
    }
)

scriptAccessSchema.pre('validate', function (next) {
    if (typeof this.hwid === 'string') {
        const normalized = this.hwid.trim().toLowerCase()
        this.hwid = normalized || null
        this.hwidNormalized = normalized || null
    } else {
        this.hwid = null
        this.hwidNormalized = null
    }

    next()
})

scriptAccessSchema.pre('save', function (next) {
    this.updatedAt = new Date()
    next()
})

module.exports = mongoose.model('ScriptAccess', scriptAccessSchema)
