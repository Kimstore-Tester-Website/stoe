const { ActionRowBuilder } = require('discord.js')

function resetSelectMessage(interaction) {
    const message = interaction.message

    if (!message) {
        return Promise.resolve()
    }

    return message.edit({
        components: message.components.map(row =>
            ActionRowBuilder.from(row)
        ),
    }).catch(() => {})
}

module.exports = { resetSelectMessage }