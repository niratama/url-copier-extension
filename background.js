importScripts('constants.js', 'formatter.js');
const { formatString } = UrlCopierFormatter;

// Initialize extension
chrome.runtime.onInstalled.addListener(async () => {
    // Initialize storage with defaults if empty
    const { templates } = await chrome.storage.sync.get('templates');
    const migratedTemplates = migrateLegacyDefaultTemplates(templates || DEFAULT_TEMPLATES);
    if (!templates || JSON.stringify(templates) !== JSON.stringify(migratedTemplates)) {
        await chrome.storage.sync.set({ templates: migratedTemplates });
    }

    // Initialize last used template
    const { lastUsedTemplateId } = await chrome.storage.sync.get('lastUsedTemplateId');
    if (!lastUsedTemplateId) {
        await chrome.storage.sync.set({ lastUsedTemplateId: 'markdown' });
    }
});

// Handle Icon Click (Action)
chrome.action.onClicked.addListener(async (tab) => {
    if (tab && !isRestrictedUrl(tab.url)) {
        await openPalette({ sourceTabId: tab.id, windowId: tab.windowId });
    }
});

function isRestrictedUrl(url) {
    if (typeof url !== 'string' || url.length === 0) {
        return true;
    }
    return url.startsWith('chrome://') || url.startsWith('edge://') || url.startsWith('about:');
}

async function openPalette({ sourceTabId, windowId }) {
    const paletteUrl = chrome.runtime.getURL(`palette.html?sourceTabId=${encodeURIComponent(sourceTabId)}&sourceWindowId=${encodeURIComponent(windowId)}`);
    const popupWidth = 360;
    const popupHeight = 280;
    const activeWindow = await chrome.windows.get(windowId);
    const left = Math.round((activeWindow.left || 0) + Math.max(0, ((activeWindow.width || popupWidth) - popupWidth) / 2));
    const top = Math.round((activeWindow.top || 0) + Math.max(0, ((activeWindow.height || popupHeight) - popupHeight) / 2));
    await chrome.windows.create({
        url: paletteUrl,
        type: 'popup',
        width: popupWidth,
        height: popupHeight,
        left,
        top,
        focused: true
    });
}

async function copyTab(tab, templateId) {
    if (!tab || isRestrictedUrl(tab.url)) {
        return false;
    }

    const { templates } = await chrome.storage.sync.get('templates');
    const currentTemplates = migrateLegacyDefaultTemplates(templates || DEFAULT_TEMPLATES);
    const template = currentTemplates.find(t => t.id === templateId);

    if (template) {
        const text = formatString(template.format, tab.title || tab.url || '', tab.url);
        return await addToClipboard(text);
    } else {
        chrome.notifications.create({
            type: 'basic',
            iconUrl: 'icon.png',
            title: chrome.i18n.getMessage('extName'),
            message: chrome.i18n.getMessage('paletteNoTemplates')
        });
        return false;
    }
}

async function copyAllTabsInWindow(windowId, templateId) {
    const { templates } = await chrome.storage.sync.get('templates');
    const currentTemplates = migrateLegacyDefaultTemplates(templates || DEFAULT_TEMPLATES);

    const targetId = templateId || (currentTemplates[0] ? currentTemplates[0].id : 'markdown');
    const template = currentTemplates.find(t => t.id === targetId);

    if (!template) {
        return false;
    }

    const tabs = await chrome.tabs.query({ windowId });
    const validTabs = tabs.filter(tab => tab && tab.url && !isRestrictedUrl(tab.url));
    if (validTabs.length === 0) {
        return false;
    }

    const text = validTabs
        .map(tab => formatString(template.format, tab.title || tab.url || '', tab.url))
        .join('\n');
    return await addToClipboard(text);
}

// Clipboard Helper using Offscreen Document
async function addToClipboard(text) {
    try {
        await setupOffscreenDocument('offscreen.html');

        // Send message to offscreen document
        const response = await chrome.runtime.sendMessage({
            type: 'copy-data',
            target: 'offscreen-doc',
            data: text
        });

        if (response && response.success) {
            return true;
        }
    } catch {
        // Fall through to failure notification
    }

    chrome.notifications.create({
        type: 'basic',
        iconUrl: 'icon.png',
        title: chrome.i18n.getMessage('extName'),
        message: chrome.i18n.getMessage('copyErrorMsg')
    });
    return false;
}

// Handle keyboard shortcuts
chrome.commands.onCommand.addListener(async (command) => {
    if (command === 'copy-last-used') {
        const { lastUsedTemplateId, templates } = await chrome.storage.sync.get(['lastUsedTemplateId', 'templates']);
        const currentTemplates = migrateLegacyDefaultTemplates(templates || DEFAULT_TEMPLATES);
        const matchedTemplate = currentTemplates.find(t => t.id === lastUsedTemplateId) || currentTemplates[0];
        const targetTemplateId = matchedTemplate ? matchedTemplate.id : lastUsedTemplateId;

        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab && !isRestrictedUrl(tab.url)) {
            const copied = await copyTab(tab, targetTemplateId);
            if (copied && targetTemplateId && targetTemplateId !== lastUsedTemplateId) {
                await chrome.storage.sync.set({ lastUsedTemplateId: targetTemplateId });
            }
        }
    } else if (command === 'show-palette') {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab && !isRestrictedUrl(tab.url)) {
            await openPalette({ sourceTabId: tab.id, windowId: tab.windowId });
        }
    } else if (command === 'copy-slot-1' || command === 'copy-slot-2') {
        const slotKey = command === 'copy-slot-1' ? 'slot1TemplateId' : 'slot2TemplateId';
        const result = await chrome.storage.sync.get([slotKey, 'templates']);
        const templates = migrateLegacyDefaultTemplates(result.templates || DEFAULT_TEMPLATES);
        const templateId = result[slotKey];

        if (templateId) {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tab) {
                await copyTab(tab, templateId);
            }
        }
    }
});

let creating; // A global promise to avoid concurrency issues
async function setupOffscreenDocument(path) {
    // Check if offscreen document exists
    const existingContexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [chrome.runtime.getURL(path)]
    });

    if (existingContexts.length > 0) {
        return;
    }

    // Create offscreen document
    if (creating) {
        await creating;
    } else {
        creating = chrome.offscreen.createDocument({
            url: path,
            reasons: ['CLIPBOARD'],
            justification: 'To copy text to clipboard',
        });
        try {
            await creating;
        } finally {
            creating = null;
        }
    }
}

// Handle messages from content script (Palette)
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'get-templates') {
        chrome.storage.sync.get('templates').then(({ templates }) => {
            sendResponse({ templates: templates || DEFAULT_TEMPLATES });
        });
        return true; // Keep channel open for async response
    } else if (message.type === 'copy-template') {
        (async () => {
            try {
                const tab = typeof message.sourceTabId === 'number'
                    ? await chrome.tabs.get(message.sourceTabId).catch(() => null)
                    : (sender.tab || null);

                if (!tab || isRestrictedUrl(tab.url)) {
                    sendResponse({ success: false });
                    return;
                }

                const copied = await copyTab(tab, message.templateId);
                if (copied) {
                    await chrome.storage.sync.set({ lastUsedTemplateId: message.templateId });
                }
                sendResponse({ success: copied });
            } catch {
                sendResponse({ success: false });
            }
        })();
        return true;
    } else if (message.type === 'copy-all-tabs') {
        const windowId = message.sourceWindowId;
        if (typeof windowId !== 'number') {
            sendResponse({ success: false });
            return true;
        }

        copyAllTabsInWindow(windowId, message.templateId).then(async (copied) => {
            if (copied && message.templateId) {
                await chrome.storage.sync.set({ lastUsedTemplateId: message.templateId });
            }
            sendResponse({ success: copied });
        }).catch(() => {
            sendResponse({ success: false });
        });
        return true;
    }
});
