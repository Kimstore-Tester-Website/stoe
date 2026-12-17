
const mongoose = require('mongoose')
const { formatCurrency } = require('../services/currency')

const productSchema = new mongoose.Schema({
    productId: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
    },

    name: {
        type: String,
        required: true,
    },

    description: {
        type: String,
        default: 'No description.',
    },

    price: {
        type: Number,
        required: true,
    },

    fiatPrice: {
        type: Number,
        default: 0,
    },

    priceIDR: {
        type: Number,
        default: 0,
        min: 0,
    },

    imageUrl: {
        type: String,
        default: null,
    },

    stock: {
        type: [String],
        default: [],
    },

    lastSold: {
        type: [String],
        default: [],
    },

    active: {
        type: Boolean,
        default: true,
    },

    category: {
        type: String,
        default: 'General',
    },

    buyerRoleIds: {
        type: [String],
        default: [],
    },

    totalSold: {
        type: Number,
        default: 0,
    },

    isScript: {
        type: Boolean,
        default: false,
    },

    scriptChannelId: {
        type: String,
        default: null,
    },

    panelMessageId: {
        type: String,
        default: null,
    },

    createdAt: {
        type: Date,
        default: Date.now,
    }
})

module.exports = mongoose.model('Product', productSchema)