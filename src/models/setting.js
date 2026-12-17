const mongoose = require('mongoose')

const settingSchema = new mongoose.Schema({
    key: {
        type: String,
        required: true,
        unique: true,
    },

    value: {
        type: mongoose.Schema.Types.Mixed,
        default: null,
    },

    updatedAt: {
        type: Date,
        default: Date.now,
    },
}, {
    versionKey: false,
    collection: 'settings',
})

module.exports = mongoose.model('Setting', settingSchema)
