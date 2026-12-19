const {
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    ChannelSelectMenuBuilder,
    RoleSelectMenuBuilder,
    UserSelectMenuBuilder,
    ChannelType,
} = require('discord.js')
const config = require('../config')
const settings = require('./settings')
const { formatIDR, formatCurrency, formatProductPrice, formatPriceWithWL, formatScriptPriceText } = require('./currency')

function productOption(p) {
    const available = p.active && (p.isScript || p.stock.length > 0)
    const rate = settings.getSync('gtid_buy_rate_dl', 0)

    const pricePart = formatScriptPriceText(p.priceIDR, rate)

    const detail = p.isScript ? 'Script Access' : `Stock: ${p.stock.length}`

    return {
        label: p.name.slice(0, 100),
        value: p.productId,
        emoji: available ? config.emoji.success : config.emoji.error,
        description: `${pricePart} | ${detail}`.slice(0, 100),
    }
}

function buildBackButton(customId, label = 'Back') {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(customId)
            .setLabel(label)
            .setEmoji(`${config.emoji.back}`)
            .setStyle(ButtonStyle.Secondary)
    )
}

function buildControlPanel(products, activeLicenses = 0, statusMessage = '') {
    const embed = new EmbedBuilder()
        .setColor(config.colors.info)
        .setDescription([
            statusMessage,
            `${config.emoji.admin} **Owner Control Panel**`,
            '',
            `${config.emoji.arrow} Active Licenses: **${activeLicenses}**`,
            `${config.emoji.arrow} Total Products: **${products.length}** Products`,
            `${config.emoji.arrow} Choose a section below to manage the store. Be careful, since each section is sensitive.`,
        ].filter(Boolean).join('\n'))

    const menu = new StringSelectMenuBuilder()
        .setCustomId('ctrl_menu')
        .setPlaceholder('Select a section to manage')
        .addOptions(
            {
                label: 'Products',
                value: 'nav_products',
                emoji: config.emoji.stock,
                description: 'Manage your store products',
            },
            {
                label: 'Create Product',
                value: 'nav_create',
                emoji: config.emoji.cart,
                description: 'Create a new product',
            },
            {
                label: 'Product Overview',
                value: 'nav_stock',
                emoji: config.emoji.blue_crown,
                description: 'View all registered products',
            },
            {
                label: 'Users & Balances',
                value: 'nav_users',
                emoji: config.emoji.user,
                description: 'Manage user balances and accounts',
            },
            {
                label: 'License Identity Management',
                value: 'nav_licenseIdentity',
                emoji: config.emoji.verify,
                description: 'Search buyers and manage Script Product License Identities',
            },
            {
                label: 'Send Panels',
                value: 'nav_panels',
                emoji: config.emoji.deposit,
                description: 'Send store and top-up panels',
            },
            {
                label: 'Purchase Recovery',
                value: 'nav_recovery',
                emoji: config.emoji.warning,
                description: 'Review and resolve flagged purchases',
            }
        )

    const row = new ActionRowBuilder().addComponents(menu)

    const refresh = new ButtonBuilder()
        .setCustomId('ctrl_refresh')
        .setEmoji(`${config.emoji.loading}`)
        .setLabel('Refresh')
        .setStyle(ButtonStyle.Secondary)

    return {
        embeds: [embed],
        components: [
            row,
            new ActionRowBuilder().addComponents(refresh),
        ],
    }
}

function buildQrisListView(deposits, statusMessage = '') {
    const lines = deposits.length > 0
        ? deposits.map(d => [
            `${config.emoji.coin} **${d.transactionId}**`,
            `${config.emoji.arrow} ${formatIDR(d.amountOriginal)} -> **${d.amountWL} ${config.emoji.wl}** | GrowID: **${d.growId}** | <t:${Math.floor(new Date(d.createdAt).getTime() / 1000)}:R>`,
        ].join('\n'))
        : [`${config.emoji.verify} No pending QRIS deposits.`]

    const embed = new EmbedBuilder()
        .setColor(config.colors.info)
        .setDescription([
            statusMessage,
            `${config.emoji.coin} **QRIS Deposits (Pending)**`,
            '',
            ...lines,
        ].filter(Boolean).join('\n').slice(0, 4096))

    const select = new StringSelectMenuBuilder()
        .setCustomId('ctrl_s_qris_pick')
        .setPlaceholder('Select a QRIS deposit to review')
        .addOptions(deposits.slice(0, 25).map(d => ({
            label: d.transactionId.slice(0, 100),
            description: `${d.growId} | ${d.amountWL} WL`.slice(0, 100),
            value: d._id.toString(),
            emoji: config.emoji.coin,
        })))

    if (deposits.length === 0) {
        select.setDisabled(true)
        select.setOptions([{
            label: 'Nothing pending',
            value: 'none',
            description: 'No pending QRIS deposits',
        }])
    }

    return {
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(select),
        ],
    }
}

function buildQrisDetail(deposit, statusMessage = '') {
    const pending = deposit.status === 'pending'

    const embed = new EmbedBuilder()
        .setColor(config.colors.info)
        .setDescription([
            statusMessage,
            `${config.emoji.coin} **QRIS Deposit Detail**`,
            '',
            `${config.emoji.arrow} Request ID: **${deposit.transactionId}**`,
            `${config.emoji.arrow} GrowID: **${deposit.growId}**`,
            `${config.emoji.arrow} Buyer: **${maskName(String(deposit.discordId || '-'))}**`,
            `${config.emoji.arrow} Amount to pay: **${formatIDR(deposit.amountOriginal)}**`,
            `${config.emoji.arrow} Balance credit: **${deposit.amountWL} ${config.emoji.wl}**`,
            `${config.emoji.arrow} Status: **${deposit.status.toUpperCase()}**`,
            deposit.statusReason ? `${config.emoji.arrow} Reason/Note: ${deposit.statusReason}` : null,
            `${config.emoji.arrow} Created: <t:${Math.floor(new Date(deposit.createdAt).getTime() / 1000)}:F>`,
            '',
            pending
                ? `${config.emoji.warning} Verify the payment in your e-wallet/bank BEFORE approving. Approve credits the buyer exactly once; double-click or retry cannot credit twice.`
                : `${config.emoji.arrow} This request is already processed. Nothing can change it anymore.`,
        ].filter(Boolean).join('\n'))

    const approve = new ButtonBuilder()
        .setCustomId(`ctrl_s_qris_ok_${deposit._id.toString()}`)
        .setLabel('Approve & Credit')
        .setStyle(ButtonStyle.Success)
        .setDisabled(!pending)

    const reject = new ButtonBuilder()
        .setCustomId(`ctrl_s_qris_no_${deposit._id.toString()}`)
        .setLabel('Reject')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(!pending)

    const back = buildBackButton('ctrl_s_qris_back', 'Back')

    return {
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(approve, reject, back),
        ],
    }
}

function buildProductsView(products, statusMessage = '') {
    const description = [
        statusMessage,
        `${config.emoji.stock} **Product Manager**`,
        `${config.emoji.arrow} ${config.emoji.success} available, ${config.emoji.error} out of stock`,
        `${config.emoji.arrow} Pick a product below to open its action menu. Be careful, since each section is sensitive.`,
    ].filter(Boolean)

    const embed = new EmbedBuilder()
        .setColor(config.colors.info)
        .setDescription(description.join('\n'))

    const options = products.slice(0, 25).map(productOption)

    if (options.length === 0) {
        options.push({
            label: 'No products yet',
            value: 'ctrl_none',
            emoji: `${config.emoji.warning}`,
            description: 'Use Create Product first',
        })
    }

    const select = new StringSelectMenuBuilder()
        .setCustomId('ctrl_product')
        .setPlaceholder('Manage a product...')
        .addOptions(options)

    if (products.length === 0) {
        select.setDisabled(true)
    }

    return {
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(select),
        ],
    }
}

function buildProductMenu(product) {
    const roleText = product.buyerRoleIds.length > 0
        ? product.buyerRoleIds.map(r => `<@&${r}>`).join(' ')
        : 'Not set'
    const channelText = product.scriptChannelId ? `<#${product.scriptChannelId}>` : 'Not set'

    const descLines = [
        `${config.emoji.arrow} Product Name: **${product.name}**`,
        `${config.emoji.arrow} Product ID: **${product.productId}**`,
        `${config.emoji.arrow} Category: **${product.category}**`,
        `${config.emoji.arrow} Product Price: **${product.isScript
            ? formatScriptPriceText(product.priceIDR, settings.getSync('gtid_buy_rate_dl', 0))
            : formatProductPrice(product.priceIDR, settings.getSync('gtid_buy_rate_dl', 0))}**`,
    ]

    if (product.isScript) {
        descLines.push(
            `${config.emoji.arrow} Product Script Type: **On**`,
            `${config.emoji.arrow} Channel: ${channelText}`,
            `${config.emoji.arrow} Role: ${roleText}`,
        )

        if (!product.active) {
            descLines.push(`${config.emoji.warning} Script Setup: **Incomplete, product hidden from store**`)
        }
    } else {
        descLines.push(
            `${config.emoji.arrow} Available Stock: **${product.stock.length}**`,
            `${config.emoji.arrow} Buyer Role: ${roleText}`,
        )
    }
    
    const actionOptions = [
        { label: 'Rename Product', value: 'act_rename', emoji: `${config.emoji.user}`, description: 'Change the product name' },
        { label: 'Rename Code ID', value: 'act_rename_id', emoji: `${config.emoji.stock}`, description: 'Change the product Code ID' },
        { label: 'Rename Category', value: 'act_category', emoji: `${config.emoji.blue_crown}`, description: 'Change this product category only' },
        { label: 'Change Product Price', value: 'act_fiat', emoji: `${config.emoji.coin}`, description: 'Change the product price in IDR' },
    ]

    if (!product.isScript) {
        actionOptions.push(
            { label: 'Add Stock', value: 'act_add_stock', emoji: `${config.emoji.cart}`, description: 'Add items to the stock' },
            { label: 'Delete Stock', value: 'act_delete_stock', emoji: `${config.emoji.warning}`, description: 'Remove items from the stock' },
            { label: 'Send Stock', value: 'act_send_stock', emoji: `${config.emoji.deposit}`, description: 'Send stock items to a buyer via DM' },
        )
    }

    actionOptions.push(
        {
            label: product.isScript ? 'Script Access: On' : 'Script Access: Off',
            value: 'act_script',
            emoji: `${config.emoji.loading}`,
            description: 'Toggle script delivery for this product',
        },
        { label: 'Delete Product', value: 'act_delete', emoji: `${config.emoji.error}`, description: 'Permanently delete this product' },
    )

    const actions = new StringSelectMenuBuilder()
        .setCustomId(`ctrl_p_act_${product.productId}`)
        .setPlaceholder('Choose an action...')
        .addOptions(actionOptions)

    const rows = [
        new ActionRowBuilder().addComponents(actions),
    ]

    if (product.isScript) {
        rows.push(new ActionRowBuilder().addComponents(
            new ChannelSelectMenuBuilder()
                .setCustomId(`ctrl_p_channel_${product.productId}`)
                .setPlaceholder('Set the script channel...')
                .setChannelTypes(ChannelType.GuildText),
        ))
    }

    rows.push(new ActionRowBuilder().addComponents(
        new RoleSelectMenuBuilder()
            .setCustomId(`ctrl_p_role_${product.productId}`)
            .setPlaceholder('Set the buyer role...'),
    ))

    rows.push(
        buildBackButton('ctrl_back_products', 'Back to Products')
    )
    return { content: descLines.join('\n'), embeds: [], components: rows }
}

function buildUsersView() {
    const embed = new EmbedBuilder()
        .setColor(config.colors.info)
        .setTitle(`${config.emoji.user} Users & Balances ${config.emoji.user}`)
        .setDescription([
            `${config.emoji.arrow} Balance uses ${config.emoji.wl} / ${config.emoji.dl} / ${config.emoji.bgl}`,
            `${config.emoji.arrow} Pick an action below, then pick the target user.`,
        ].join('\n'))

    const menu = new StringSelectMenuBuilder()
        .setCustomId('ctrl_user_menu')
        .setPlaceholder('Choose a user action...')
        .addOptions(
            { label: 'Add Balance', value: 'u_add', emoji: `${config.emoji.balance}`, description: 'Add balance to a user' },
            { label: 'Remove Balance', value: 'u_remove', emoji: `${config.emoji.warning}`, description: 'Remove balance from a user' },
            { label: 'Check User', value: 'u_check', emoji: `${config.emoji.stock}`, description: 'Show the account and balance of a user' },
        )

    return {
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(menu),
        ],
    }
}

function buildUserPickView(action) {
    const titles = {
        add: `${config.emoji.balance} Add Balance ${config.emoji.balance}`,
        remove: `${config.emoji.warning} Remove Balance ${config.emoji.warning}`,
        check: `${config.emoji.user} Check User ${config.emoji.user}`,
    }

    const embed = new EmbedBuilder()
        .setColor(config.colors.info)
        .setTitle(titles[action])
        .setDescription(`${config.emoji.arrow} Pick the target user below.`)

    const row = new ActionRowBuilder().addComponents(
        new UserSelectMenuBuilder()
            .setCustomId(`ctrl_upick_${action}`)
            .setPlaceholder('Pick the user...'),
    )

    return {
        embeds: [embed],
        components: [
            row,
            buildBackButton('ctrl_back_users', 'Back to Users'),
        ],
    }
}

function buildLicenseUserSearchView() {
    const embed = new EmbedBuilder()
        .setColor(config.colors.info)
        .setTitle(`${config.emoji.verify} License Identity Management`)
        .setDescription(
            `${config.emoji.arrow} Select the buyer to manage their Script Product License Identity.`
        )

    return {
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(
                new UserSelectMenuBuilder()
                    .setCustomId('ctrl_licenseIdentity_user')
                    .setPlaceholder('Search buyer by Discord username or ID')
                    .setMinValues(1)
                    .setMaxValues(1)
            ),
        ],
    }
}

function buildLicenseProductPickView(user, products) {
    const menu = new StringSelectMenuBuilder()
        .setCustomId(`ctrl_licenseIdentity_product:${user.discordId}`)
        .setPlaceholder('Select the Script Product')
        .setMinValues(1)
        .setMaxValues(1)

    if (products.length > 0) {
        menu.addOptions(products.slice(0, 25).map(product => ({
            label: String(product.name).slice(0, 100),
            value: product.productId,
            emoji: config.emoji.blue_crown,
        })))
    } else {
        menu.addOptions({
            label: 'No purchased Script Products found',
            value: 'licenseIdentity_none',
            emoji: config.emoji.warning,
        })

        menu.setDisabled(true)
    }

    const embed = new EmbedBuilder()
        .setColor(config.colors.info)
        .setTitle(`${config.emoji.verify} License Identity Management`)
        .setDescription([
            `${config.emoji.user} Discord ID: **${user.discordId}**`,
            `${config.emoji.arrow} Username: **${String(user.discordTag || 'Unknown').slice(0, 80)}**`,
            '',
            `${config.emoji.arrow} Select the Script Product to manage.`,
        ].join('\n'))

    return {
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(menu),
            buildBackButton('ctrl_licenseIdentity_search', 'Back to User Search'),
        ],
    }
}

function buildOwnerLicenseDetail(user, product, access, statusMessage = '') {
    const embed = new EmbedBuilder()
        .setColor(config.colors.info)
        .setTitle(`${config.emoji.verify} License Identity Management`)
        .setDescription([
            statusMessage,
            `${config.emoji.user} Discord ID: **${user.discordId}**`,
            `${config.emoji.arrow} Username: **${String(user.discordTag || 'Unknown').slice(0, 80)}**`,
            `${config.emoji.arrow} Product Script: **${product.name}**`,
            `${config.emoji.arrow} Current License Identity: ${access?.licenseIdentity ? `\`${access.licenseIdentity}\`` : '**Not registered**'}`,
        ].filter(Boolean).join('\n'))

    const buttons = []

    if (access?.licenseIdentity) {
        buttons.push(
            new ButtonBuilder()
                .setCustomId(`ctrl_licenseIdentity_change:${user.discordId}:${product.productId}`)
                .setLabel('Change License Identity')
                .setStyle(ButtonStyle.Primary),

            new ButtonBuilder()
                .setCustomId(`ctrl_licenseIdentity_remove:${user.discordId}:${product.productId}`)
                .setLabel('Remove License Identity')
                .setStyle(ButtonStyle.Danger)
        )
    } else {
        buttons.push(
            new ButtonBuilder()
                .setCustomId(`ctrl_licenseIdentity_add:${user.discordId}:${product.productId}`)
                .setLabel('Add License Identity')
                .setStyle(ButtonStyle.Success)
        )
    }

    return {
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(buttons),
            buildBackButton(`ctrl_licenseIdentity_userback:${user.discordId}`, 'Back to Script Products'),
        ],
    }
}

function buildLicenseRemoveConfirm(discordId, productId, licenseIdentity) {
    const embed = new EmbedBuilder()
        .setColor(config.colors.warning)
        .setTitle(`${config.emoji.warning} Confirm License Identity Removal`)
        .setDescription([
            `${config.emoji.user} Buyer: **${discordId}**`,
            `${config.emoji.blue_crown} Product Script: **${productId}**`,
            `${config.emoji.verify} Current License Identity: \`${licenseIdentity}\``,
            '',
            `${config.emoji.error} This removes the active License Identity binding. The buyer lifetime Free Add entitlement will not be restored.`,
            '',
            `${config.emoji.arrow} Confirm this action?`,
        ].join('\n'))

    return {
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId(`ctrl_licenseIdentity_remove_yes:${discordId}:${productId}`)
                    .setLabel('Confirm Remove')
                    .setStyle(ButtonStyle.Danger),

                new ButtonBuilder()
                    .setCustomId(`ctrl_licenseIdentity_remove_no:${discordId}:${productId}`)
                    .setLabel('Cancel')
                    .setStyle(ButtonStyle.Secondary)
            ),
        ],
    }
}

function buildSendPanelsMenu(categories,activeCategories = new Set(), selectedCategory = null) {
    const embed = new EmbedBuilder()
        .setColor(config.colors.info)
        .setDescription([
            `${config.emoji.cart} **Send Panel Products**`,
            ``,
            `${config.emoji.arrow} 1. Select product category`,
            `${config.emoji.arrow} 2. Target channel for the Products panel`,
            `${config.emoji.arrow} 3. Target channel for the Top Up panel`,
        ].join('\n'))

    const filterOptions = categories.slice(0, 25).map(category => {
        const isActive = activeCategories.has(
        String(category).toLowerCase()
        )

        return {
            label: String(category).slice(0, 100),
            value: `ctrl_cat_${category}`,
            emoji: isActive ? config.emoji.success : config.emoji.error,
            description: isActive
                ? 'Active products available in this category'
                : 'No active products found in this category',
            default: String(category).toLowerCase() ===
                String(selectedCategory || '').toLowerCase(),
        }
    })

    if (filterOptions.length === 0) {
        filterOptions.push({
            label: 'No categories available',
            value: 'ctrl_no_categories',
            emoji: config.emoji.error,
            description: 'Create a product first',
        })
    }

    const filterRow = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId('ctrl_filter')
            .setPlaceholder('1. Select product category')
            .addOptions(filterOptions),
    )

    const storeRow = new ActionRowBuilder().addComponents(
        new ChannelSelectMenuBuilder()
            .setCustomId('ctrl_send_store')
            .setPlaceholder('2. Send the Products panel to...')
            .setChannelTypes(ChannelType.GuildText),
    )

    const topUpRow = new ActionRowBuilder().addComponents(
        new ChannelSelectMenuBuilder()
            .setCustomId('ctrl_send_topup')
            .setPlaceholder('3. Send the Top Up panel to...')
            .setChannelTypes(ChannelType.GuildText),
    )

    return {
        embeds: [embed],
        components: [filterRow, storeRow, topUpRow],
    }
}

function buildProductOverviewText(products) {
    const groupedProducts = new Map()

    for (const product of products) {
        const category = String(product.category || 'General').trim() || 'General'
        const key = category.toLowerCase()

        if (!groupedProducts.has(key)) {
            groupedProducts.set(key, {
                name: category,
                products: [],
            })
        }

        groupedProducts.get(key).products.push(product)
    }

    const sortedGroups = [...groupedProducts.values()].sort((a, b) =>
        a.name.localeCompare(b.name)
    )

    const lines = sortedGroups.flatMap(group => [
        `${config.emoji.fire} **Product Category: ${group.name}**`,
        ...group.products.map(product =>
            `${config.emoji.arrow} Product Name & Product ID: **${product.name}** & **${product.productId}**`
        ),
        '',
    ])

    return `${config.emoji.blue_crown} **Product Overview** ${config.emoji.blue_crown}\n\n${lines.join('\n')}`.trim().slice(0, 2000)
}

function buildProductOverviewView(products) {
    return { content: buildProductOverviewText(products), components: [] }
}

function buildRecoveryView(purchases, statusMessage = '') {
    const description = [
        statusMessage,
        `${config.emoji.warning} **Purchase Recovery**`,
        `${config.emoji.arrow} Flagged purchases: **${purchases.length}**`,
        `${config.emoji.arrow} Verify delivery proof yourself before deciding. Nothing is ever sent automatically from this menu.`,
    ].filter(Boolean)

    const embed = new EmbedBuilder()
        .setColor(config.colors.warning)
        .setDescription(description.join('\n'))

    const options = purchases.slice(0, 25).map(p => ({
        label: `${p.productName} (${p.quantity}x) | ...${p.transactionId.slice(-6)}`.slice(0, 100),
        value: `rv_${p.transactionId}`,
        emoji: `${config.emoji.warning}`,
        description: `${p.totalPrice} WL | ${String(p.lastDeliveryError || 'no error detail').slice(0, 60)}`.slice(0, 100),
    }))

    if (options.length === 0) {
        options.push({
            label: 'Nothing needs review',
            value: 'rv_none',
            emoji: `${config.emoji.success}`,
            description: 'No purchases flagged for manual review',
        })
    }

    const select = new StringSelectMenuBuilder()
        .setCustomId('ctrl_recovery_pick')
        .setPlaceholder('Open a flagged transaction...')
        .addOptions(options)

    if (purchases.length === 0) {
        select.setDisabled(true)
    }

    return {
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(select),
        ],
    }
}

function buildRecoveryDetail(purchase, statusMessage = '') {
    const messageIds = (purchase.deliveryMessageIds || [])

    const startedAt = purchase.deliveryStartedAt
        ? `<t:${Math.floor(new Date(purchase.deliveryStartedAt).getTime() / 1000)}:F>`
        : 'Not started'

    const deliveredAt = purchase.deliveredAt
        ? `<t:${Math.floor(new Date(purchase.deliveredAt).getTime() / 1000)}:F>`
        : 'Not yet'

    const createdAt = purchase.createdAt
        ? `<t:${Math.floor(new Date(purchase.createdAt).getTime() / 1000)}:F>`
        : 'Unknown'

    const lines = [
        statusMessage,
        `${config.emoji.coin} **Transaction ID:** \`${purchase.transactionId}\``,
        `${config.emoji.arrow} Buyer: <@${purchase.discordId}> (GrowID: **${purchase.growId}**)`,
        `${config.emoji.arrow} Product: **${purchase.productName}** (\`${purchase.productId}\`)`,
        `${config.emoji.arrow} Quantity: **${purchase.quantity}x**`,
        `${config.emoji.arrow} Total Paid: **${formatPriceWithWL(purchase.totalPriceIDR, purchase.totalPrice)}**`,
        `${config.emoji.arrow} Payment Status: **${purchase.paymentStatus}**`,
        `${config.emoji.arrow} Fulfillment Status: **${purchase.fulfillmentStatus}**`,
        `${config.emoji.arrow} Created: ${createdAt}`,
        `${config.emoji.arrow} Delivery Started: ${startedAt}`,
        `${config.emoji.arrow} Delivered At: ${deliveredAt}`,
        `${config.emoji.arrow} Delivery Message IDs: ${messageIds.length > 0 ? messageIds.map(id => `\`${id}\``).join(' ') : 'None recorded'}`,
        `${config.emoji.arrow} Stock Items Allocated: **${(purchase.stockItems || []).length}** (not returned to inventory automatically)`,
        `${config.emoji.arrow} Buyer Roles: **${(purchase.buyerRoleIds || []).length}** (stock: granted at purchase, script: granted during fulfillment)`,
    ]

    if (purchase.lastDeliveryError) {
        lines.push(
            `${config.emoji.warning} Last Delivery Error:`,
            '```' + String(purchase.lastDeliveryError).slice(0, 500) + '```'
        )
    }

    const logs = (purchase.reviewLog || []).slice(-5)

    if (logs.length > 0) {
        lines.push(`${config.emoji.stock} Recent Review Log:`)

        for (const entry of logs) {
            const stamp = entry.at
                ? `<t:${Math.floor(new Date(entry.at).getTime() / 1000)}:f>`
                : ''

            lines.push(`${config.emoji.arrow} \`${entry.action}\` <@${entry.byDiscordId}> ${stamp}${entry.note ? ` - ${entry.note}` : ''}`)
        }
    }

    const txKey = purchase.transactionId

    return {
        embeds: [
            new EmbedBuilder()
                .setColor(config.colors.warning)
                .setDescription(lines.filter(Boolean).join('\n').slice(0, 4096))
        ],
        components: [
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId(`ctrl_rv_delivered_${txKey}`)
                    .setLabel('Mark as Delivered')
                    .setStyle(ButtonStyle.Success),
                new ButtonBuilder()
                    .setCustomId(`ctrl_rv_note_${txKey}`)
                    .setLabel('Add Note')
                    .setStyle(ButtonStyle.Secondary),
            ),
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('ctrl_back_recovery')
                    .setLabel('Back to Recovery List')
                    .setEmoji(`${config.emoji.back}`)
                    .setStyle(ButtonStyle.Secondary),
            ),
        ],
    }
}

function maskName(name) {
    return `${String(name || 'Buyer').trim().slice(0, 2)}***`
}

function buildUserInfoText(user) {
    return [
        `${config.emoji.user} **User Info** <@${user.discordId}>`,
        '',
        `${config.emoji.arrow} GrowID: **${user.growId || 'Not set'}**`,
        `${config.emoji.arrow} Balance: **${user.getFormattedBalance()}**`,
        `${config.emoji.arrow} Total Spent: **${formatCurrency(user.totalSpent)}**`,
        '',
    ].join('\n')
}

module.exports = {
    buildControlPanel,
    buildProductsView,
    buildProductMenu,
    buildUsersView,
    buildUserPickView,
    buildLicenseUserSearchView,
    buildLicenseProductPickView,
    buildOwnerLicenseDetail,
    buildLicenseRemoveConfirm,
    buildSendPanelsMenu,
    buildProductOverviewText,
    buildProductOverviewView,
    buildRecoveryView,
    buildRecoveryDetail,
    buildQrisListView,
    buildQrisDetail,
    maskName,
    buildUserInfoText,
}
