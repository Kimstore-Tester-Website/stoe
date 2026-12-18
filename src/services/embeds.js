const { EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder, AttachmentBuilder } = require('discord.js')
const path = require('path')
const config = require('../config')
const settings = require('./settings')
const qris = require('./qris')
const { formatIDR, buyerPriceText, idrToWL } = require('./currency')
const spacerFile = new AttachmentBuilder(
    path.join(__dirname, '..', '..', 'assets', 'spacer.png'),
    { name: 'spacer.png' }
)

let lastPanelUpdate = Date.now()

function refreshPanelTimestamp() {
    lastPanelUpdate = Date.now()
}

function updatedAt() {
    return `${config.emoji.loading} Last Update: <t:${Math.floor(lastPanelUpdate / 1000)}:R>`
}

function currentRate() {
    return settings.getSync('gtid_buy_rate_dl', 0)
}

function storeDescription(products) {
    const totalSold = products.reduce(
        (sum, product) => sum + product.totalSold,
        0
    )

    const ranked = [...products]
        .filter(product => product.totalSold > 0)
        .sort((a, b) => b.totalSold - a.totalSold)
        .slice(0, 25)

    const soldSection = [
        `${config.emoji.verify} Total Product Sold: **${totalSold}x**`,
        ...ranked.map(product =>
            `${config.emoji.arrow} ${product.name}: **${product.totalSold}x**`
        ),
    ]

    const separator = '─────────────────────'
    const rate = currentRate()

    const blocks = products.slice(0, 25).map(product => {
        const priceLine = buyerPriceText(product, rate)

        return [
            separator,
            `${config.emoji.fire} **${product.name}** ${config.emoji.fire}`,
            `${config.emoji.arrow} Code: **${product.productId}**`,
            `${config.emoji.arrow} Price: **${priceLine}**`,
            ...(!product.isScript
                ? [`${config.emoji.arrow} Stock: **${product.stock.length}**`]
                : []),
        ].join('\n')
    })

    if (products.length > 0) {
        blocks.push(separator)
    }

    return [
        soldSection.join('\n'),
        updatedAt(),
        `${config.emoji.arrow} ${config.emoji.dl} Rate: **${rate > 0 ? formatIDR(rate) : 'Unavailable'}**`,
        products.length > 0
            ? blocks.join('\n')
            : `${config.emoji.warning} No products yet.`,
    ].join('\n\n')
}

function buildProductListPanel(products) {
    const rate = currentRate()

    const embed = new EmbedBuilder()
        .setColor(config.colors.primary)
        .setDescription(storeDescription(products).slice(0, 4096))
        .setImage('attachment://spacer.png')


    const options = products.slice(0, 25).map(product => {
        const available = product.active &&
            (product.isScript || product.stock.length > 0)
    
        let detail
    
        if (product.isScript) {
            const priceWL = idrToWL(product.priceIDR, rate)
        
            let priceText = 'Price unavailable'
        
            if (
                Number.isSafeInteger(product.priceIDR) &&
                product.priceIDR > 0 &&
                Number.isSafeInteger(priceWL) &&
                priceWL > 0
            ) {
                const bgl = Math.floor(priceWL / 10000)
                const dl = Math.floor((priceWL % 10000) / 100)
                const wl = priceWL % 100
            
                const parts = []
            
                if (bgl > 0) parts.push(`${bgl} BGL`)
                if (dl > 0) parts.push(`${dl} DL`)
                if (wl > 0) parts.push(`${wl} WL`)
                
                priceText = `${formatIDR(product.priceIDR)} / ${parts.join(' ')}`
            }
        
            detail = `Code: ${product.productId} | Price: ${priceText}`
        } else {
            detail = `Code: ${product.productId} | Stock: ${product.stock.length}`
        }
    
        return {
            label: product.name.slice(0, 100),
            description: detail.slice(0, 100),
            value: product.productId,
            emoji: available ? config.emoji.success : config.emoji.error,
        }
    })
    

    if (options.length === 0) {
        options.push({
            label: 'No products available',
            value: 'none',
            emoji: config.emoji.warning,
            description: 'Check back later',
        })
    }

    const select = new StringSelectMenuBuilder()
        .setCustomId('select_buy')
        .setPlaceholder('Select a product to buy...')
        .addOptions(options)

    if (products.length === 0) {
        select.setDisabled(true)
    }

    return {
        embeds: [embed],
        files: [spacerFile],
        components: [new ActionRowBuilder().addComponents(select)],
    }
}

function buildTopUpPanel() {
    const embed = new EmbedBuilder()
        .setColor(config.colors.primary)
        .setDescription([
            `${config.emoji.faq} **Balance Top Up**`,
            ``,
            `${config.emoji.arrow} Set your account, then go to the world owner.`,
            `${config.emoji.arrow} Make sure the bot is in the world (you can test by depositing 1 ${config.emoji.wl} first), then deposit ${config.emoji.wl} / ${config.emoji.dl} / ${config.emoji.bgl} as needed.`,
        ].join('\n'))

    const options = [
        { label: 'Register Account', value: 'setgrowid', emoji: `${config.emoji.user}`, description: 'Register your GrowID' },
        { label: 'Check Balance', value: 'balance', emoji: `${config.emoji.balance}`, description: 'View your remaining balance' },
        { label: 'Check World Deposit', value: 'checkworld', emoji: `${config.emoji.cart}`, description: 'See the deposit world name' },
    ]

    if (qris.isConfigured()) {
        options.push({ label: 'Pay with QRIS', value: 'qris', emoji: `${config.emoji.coin}`, description: 'Pay IDR via QRIS to add balance' })
    }

    const select = new StringSelectMenuBuilder()
        .setCustomId('select_topup')
        .setPlaceholder('Select an option...')
        .addOptions(options)

    return { embeds: [embed], components: [new ActionRowBuilder().addComponents(select)] }
}

function buildWorldInfo() {
    if (!config.depositWorld) {
        return [
            `${config.emoji.warning} Deposit world is not configured yet.`,
            `${config.emoji.arrow} Contact the owner, or try again later.`,
        ].join('\n')
    }

    return [
        `${config.emoji.faq} **Deposit World**`,
        ``,
        `${config.emoji.arrow} World: **${String(config.depositWorld).toUpperCase()}**`,
        `${config.emoji.arrow} Deposit ${config.emoji.wl} / ${config.emoji.dl} / ${config.emoji.bgl} in that world, your balance updates automatically`,
    ].join('\n')
}

function buildBalance(user) {
    return [
        `${config.emoji.faq} Your Balance Information`,
        '',
        `${config.emoji.arrow} Your Account: **${user.growId || 'Not set'}**`,
        `${config.emoji.arrow} Your Balance Remaining: ${user.getFormattedBalance()}`,
    ].join('\n')
}

module.exports = {
    buildProductListPanel,
    buildTopUpPanel,
    buildWorldInfo,
    buildBalance,
    refreshPanelTimestamp,
}
