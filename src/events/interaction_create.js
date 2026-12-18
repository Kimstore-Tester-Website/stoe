const { handleModal, handleSelect, handleOwnerInteraction } = require('../handlers')
const { routeBuyButton } = require('../handlers/buttons')
const { handleHwidInteraction } = require('../handlers/hwid')

module.exports = {
    name: 'interactionCreate',

    async execute(interaction) {
        if ((interaction.customId || '').startsWith('hwid_buyer_')) {
            return handleHwidInteraction(interaction)
        }

        if ((interaction.customId || '').startsWith('ctrl_')) {
            return handleOwnerInteraction(interaction)
        }

        if (interaction.isButton()) {
            return routeBuyButton(interaction)
        }

        if (interaction.isStringSelectMenu()) {
            return handleSelect(interaction)
        }

        if (interaction.isModalSubmit()) {
            return handleModal(interaction)
        }
    }
}