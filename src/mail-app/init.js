import {
  inboxFolderPopulationListener,
  sentFolderPopulationListener,
  spamFolderPopulationListener,
  inboxInitialPopulationCompleted,
  sentInitialPopulationCompleted,
  spamInitialPopulationCompleted,
  emailsUpdatedListener,
} from "./listener.js";
import { createInitialState } from "./state.js";
import { getMailAppDom } from "./dom.js";
import { createUiController } from "./ui.js";
import { createLayoutController } from "./layout.js";
import { createRenderer } from "./render.js";
import { createSyncController } from "./sync.js";
import { createNotificationController } from "./notifications.js";
import {
  clearCachedEmails,
  getEmails,
  hydrateFolderCachesFromStorage,
  saveCachedEmails,
} from "./cache.js";
import {
  createForwardDraft,
  createQuotedEmailContext,
  createReplyDraft,
  getActiveBackendFolderKey,
  getFolderPaginationState,
  getSafeExternalUrl,
  isMailListNearBottom,
  resetFolderPagination,
} from "./helpers.js";
import { INITIAL_BATCH_SIZE, NEXT_BATCH_SIZE } from "./constants.js";
import {
  formatSpamRatingError,
  formatSpamRatingResponse,
} from "./spam-rating.js";
import { updateAiAssistantAvailability } from "./ai-assistant.js";
import { createReadSyncController } from "./read-sync.js";
import { createAttachmentPreview } from "./attachments.js";
import { createSearchController } from "./search.js";
import { getErrorMessage } from "../shared/errors.js";
import {
  createComposerHtmlBody,
  getComposerHtml,
  getComposerText,
  initializeComposerEditor,
  setComposerHtml,
} from "./composer-fonts.js";
import {
  createGeneratedDraftHtml,
  createSignedDraftHtml,
  getAuthoredComposerText,
  getComposerSignatureHtml,
  normalizeSignature,
} from "./signature.js";
import { activateSettingsSection } from "./settings.js";
import { initializeSignatureEditor } from "./signature-editor.js";

export function initializeMailApp({
  invoke,
  listen,
  openExternalUrl,
  createComposerWindow,
  startupWarning = null,
  storage = window.localStorage,
}) {
  const dom = getMailAppDom();

  if (
    !dom.mailBodyEl ||
    !dom.mailListPanelEl ||
    !dom.mailListEl ||
    !dom.mailReaderEl ||
    !dom.searchInputEl ||
    !dom.composeBtnEl ||
    !dom.refreshBtnEl ||
    !dom.spamCheckBtnEl
  ) {
    return;
  }

  const composerEditor = initializeComposerEditor({
    editor: dom.composeBodyInput,
    toolbar: dom.composeToolbar,
    fontSelect: dom.composeFontSelect,
    sizeSelect: dom.composeFontSizeSelect,
  });

  const state = createInitialState();
  state.folderPopulation = {
    inbox: 0,
    sent: 0,
    spam: 0,
  };
  const ui = createUiController(dom);
  if (startupWarning) {
    ui.showMessage(startupWarning, true);
  }

  let activeAttachmentPreview = null;
  let activeAttachmentContext = null;

  function closeAttachmentPreview() {
    activeAttachmentPreview?.dispose();
    activeAttachmentPreview = null;
    activeAttachmentContext = null;
    dom.attachmentPreviewModalEl?.classList.add("hidden");
    dom.attachmentPreviewBodyEl?.replaceChildren();
  }

  function showAttachmentPreview(response, context) {
    if (
      !dom.attachmentPreviewModalEl ||
      !dom.attachmentPreviewTitleEl ||
      !dom.attachmentPreviewBodyEl
    ) {
      throw new Error("The attachment preview window is unavailable.");
    }

    closeAttachmentPreview();
    activeAttachmentPreview = createAttachmentPreview(response);
    activeAttachmentContext = context;
    dom.attachmentPreviewTitleEl.textContent = response.fileName || "Attachment";

    let previewElement;
    if (activeAttachmentPreview.kind === "image") {
      previewElement = document.createElement("img");
      previewElement.className = "attachment-preview-image";
      previewElement.src = activeAttachmentPreview.objectUrl;
      previewElement.alt = response.fileName || "Attachment preview";
    } else if (activeAttachmentPreview.kind === "pdf") {
      previewElement = document.createElement("iframe");
      previewElement.className = "attachment-preview-frame";
      previewElement.src = activeAttachmentPreview.objectUrl;
      previewElement.title = `Preview of ${response.fileName || "attachment"}`;
    } else if (activeAttachmentPreview.kind === "text") {
      previewElement = document.createElement("pre");
      previewElement.className = "attachment-preview-text";
      previewElement.textContent = activeAttachmentPreview.text;
    } else {
      previewElement = document.createElement("p");
      previewElement.className = "attachment-preview-unavailable";
      previewElement.textContent =
        "A preview is not available for this file type. You can still download it.";
    }

    dom.attachmentPreviewBodyEl.append(previewElement);
    dom.attachmentPreviewModalEl.classList.remove("hidden");
  }
  function openEmailLink(rawUrl) {
    const safeUrl = getSafeExternalUrl(rawUrl);
    if (!safeUrl) {
      return;
    }

    if (typeof openExternalUrl !== "function") {
      console.error("System link opener is unavailable");
      return;
    }

    void openExternalUrl(safeUrl).catch((error) => {
      console.error("Could not open email link", error);
      ui.showMessage("Could not open this link in its default application.", true);
    });
  }

  const renderer = createRenderer(state, dom, openEmailLink);
  const layout = createLayoutController(state, dom);

  if (!invoke) {
    ui.showMessage("Backend invoke bridge is unavailable.", true);
    return;
  }

  let activeSignature = "";
  const signatureReady = invoke("get_signature")
    .then((signature) => {
      activeSignature = normalizeSignature(signature);
    })
    .catch((error) => {
      console.error("Could not load the email signature", error);
    });

  const setSignatureStatus = (message = "", isError = false) => {
    if (!dom.signatureStatusEl) return;
    dom.signatureStatusEl.textContent = message;
    dom.signatureStatusEl.classList.toggle("error", isError);
  };

  const signatureEditor = initializeSignatureEditor({
    editor: dom.signatureInputEl,
    toolbar: dom.signatureToolbarEl,
    fontSelect: dom.signatureFontSelectEl,
    onError: (message) => setSignatureStatus(message, true),
  });

  const settingsElements = {
    navButtons: dom.settingsNavButtons,
    panels: dom.settingsPanels,
  };

  dom.settingsNavButtons.forEach((button) => {
    button.addEventListener("click", () => {
      activateSettingsSection(settingsElements, button.dataset.settingsSection);
    });
  });

  const closeSettings = () => {
    dom.settingsModalEl?.classList.add("hidden");
    setSignatureStatus();
  };

  const openSettings = async () => {
    if (!dom.settingsModalEl || !signatureEditor) return;

    activateSettingsSection(settingsElements, "signature");
    dom.settingsModalEl.classList.remove("hidden");
    signatureEditor.setEnabled(false);
    if (dom.saveSignatureBtnEl) dom.saveSignatureBtnEl.disabled = true;
    setSignatureStatus("Loading signature…");

    try {
      const signature = await invoke("get_signature");
      activeSignature = normalizeSignature(signature);
      signatureEditor.setHtml(activeSignature);
      setSignatureStatus();
      signatureEditor.focus();
    } catch (error) {
      console.error("Could not load the email signature", error);
      setSignatureStatus("Could not load the signature.", true);
    } finally {
      signatureEditor.setEnabled(true);
      if (dom.saveSignatureBtnEl) dom.saveSignatureBtnEl.disabled = false;
    }
  };

  dom.saveSignatureBtnEl?.addEventListener("click", async () => {
    const signature = signatureEditor?.getHtml() ?? "";
    dom.saveSignatureBtnEl.disabled = true;
    signatureEditor?.setEnabled(false);
    setSignatureStatus("Saving…");

    try {
      await invoke("set_signature", { signature: signature || null });
      activeSignature = signature;
      setSignatureStatus(signature ? "Signature saved." : "Signature disabled.");
    } catch (error) {
      console.error("Could not save the email signature", error);
      setSignatureStatus("Could not save the signature.", true);
    } finally {
      dom.saveSignatureBtnEl.disabled = false;
      signatureEditor?.setEnabled(true);
    }
  });
  dom.closeSettingsBtnEl?.addEventListener("click", closeSettings);
  dom.cancelSettingsBtnEl?.addEventListener("click", closeSettings);
  dom.settingsModalEl?.addEventListener("click", (event) => {
    if (event.target === dom.settingsModalEl) closeSettings();
  });

  dom.closeAttachmentPreviewBtnEl?.addEventListener(
    "click",
    closeAttachmentPreview,
  );
  dom.attachmentPreviewModalEl?.addEventListener("click", (event) => {
    if (event.target === dom.attachmentPreviewModalEl) closeAttachmentPreview();
  });
  dom.downloadAttachmentBtnEl?.addEventListener("click", async () => {
    if (!activeAttachmentContext) return;

    dom.downloadAttachmentBtnEl.disabled = true;
    dom.downloadAttachmentBtnEl.setAttribute("aria-busy", "true");
    try {
      const response = await invoke("save_email_attachment", {
        uid: activeAttachmentContext.uid,
        mailbox: activeAttachmentContext.mailbox,
        partId: activeAttachmentContext.partId,
      });
      ui.showMessage(`Saved ${response.fileName} to Downloads.`);
    } catch (error) {
      ui.showMessage(
        `Could not save this attachment: ${getErrorMessage(error)}`,
        true,
      );
    } finally {
      dom.downloadAttachmentBtnEl.disabled = false;
      dom.downloadAttachmentBtnEl.removeAttribute("aria-busy");
    }
  });

  void invoke("enable_main_window_controls").catch((error) => {
    console.error("Could not enable main window controls", error);
  });

  void updateAiAssistantAvailability({
    invoke,
    button: dom.openAiAssistantBtnEl,
    panel: dom.aiAssistantPanelEl,
  });

  const cleanupListeners = [];
  let disposed = false;
  const readSync = createReadSyncController({
    state,
    renderer,
    ui,
    invoke,
    storage,
    isDisposed: () => disposed,
  });
  const sync = createSyncController(state, renderer, ui, invoke, storage, {
    reconcileEmails: readSync.reconcileEmails,
  });
  const search = createSearchController(state, renderer, ui, invoke);

  function getSelectedEmail() {
    return renderer
      .getVisibleEmails()
      .find((mail) => mail.id === state.selectedId);
  }

  function synchronizeOpenedEmail(email) {
    readSync.markAsRead(email);
  }

  const notifications = createNotificationController({
    state,
    dom,
    renderer,
    ui,
    invoke,
    listen,
    storage,
    onEmailOpened: synchronizeOpenedEmail,
  });
  const renderList = renderer.renderList;
  renderer.renderList = () => {
    if (disposed) return;
    // Background startup refresh and population events can replace the page
    // after initial sync. Keep the exact opened record outside that page.
    notifications.reconcileCache();
    renderList();
  };

  function trackListener(unlisten) {
    if (disposed) unlisten();
    else cleanupListeners.push(unlisten);
  }

  function cleanup() {
    if (disposed) return;
    disposed = true;
    state.isAppReady = false;
    closeAttachmentPreview();
    search.dispose();
    notifications.dispose();
    renderer.dispose();
    cleanupListeners.splice(0).forEach((unlisten) => {
      try {
        unlisten();
      } catch (_) {}
    });
    window.removeEventListener("pagehide", onPageHide);
  }

  void (async () => {
    if (listen) {
      const emailsUpdated = await emailsUpdatedListener((payload) => {
        if (
          disposed ||
          !payload ||
          typeof payload !== "object" ||
          !["INBOX", "Sent", "Spam"].includes(payload.mailbox) ||
          payload.provider !== getProviderLiteral(storage)
        ) {
          return;
        }

        readSync.applyServerUpdates(payload.mailbox, payload.readStateUpdates);

        if (Number(payload.newEmailsCount) > 0) {
          void sync
            .reloadMailboxFromDatabase(payload.mailbox, {
              newEmailsCount: Number(payload.newEmailsCount),
              totalEmails: Number.isInteger(payload.totalEmails)
                ? payload.totalEmails
                : null,
            })
            .catch((error) => {
              console.warn("Unable to reload updated mailbox from database", error);
            });
        }
      }, listen);

      trackListener(emailsUpdated);
      if (disposed) return;
    }

    const inboxProgress = await inboxFolderPopulationListener((progress) => {
      if (disposed) return;
      state.folderPopulation.inbox = progress;
      ui.updateDbPopulation(
        state.folderPopulation.inbox,
        state.folderPopulation.sent,
        state.folderPopulation.spam,
      );
    }, listen);

    trackListener(inboxProgress);
    if (disposed) return;

    const sentProgress = await sentFolderPopulationListener((progress) => {
      if (disposed) return;
      state.folderPopulation.sent = progress;
      ui.updateDbPopulation(
        state.folderPopulation.inbox,
        state.folderPopulation.sent,
        state.folderPopulation.spam,
      );
    }, listen);

    trackListener(sentProgress);
    if (disposed) return;

    const spamProgress = await spamFolderPopulationListener((progress) => {
      if (disposed) return;
      state.folderPopulation.spam = progress;
      ui.updateDbPopulation(
        state.folderPopulation.inbox,
        state.folderPopulation.sent,
        state.folderPopulation.spam,
      );
    }, listen);

    trackListener(spamProgress);
    if (disposed) return;

    const inboxReady = await inboxInitialPopulationCompleted(async () => {
      if (disposed) return;
      // The modal may already be dismissed while the first IMAP batch is still
      // being imported. This event is the authoritative signal that its local
      // database page can now be read, so it must not be skipped in that case.
      state.isInitialInboxDbPopulated = true;

      await sync.loadMoreEmails(INITIAL_BATCH_SIZE, {
        reset: true,
        retryWhenBusy: true,
      });
      if (disposed) return;
      await loadMoreEmailsIfListEndVisible();

      if (!disposed) ui.setSyncUiState(false);
    }, listen);

    trackListener(inboxReady);
    if (disposed) return;

    const sentReady = await sentInitialPopulationCompleted(() => {
      console.log("Initial Sent mailbox population complete");
    }, listen);

    trackListener(sentReady);
    if (disposed) return;

    const spamReady = await spamInitialPopulationCompleted(() => {
      state.isInitialSpamDbPopulated = true;
      console.log("Initial Spam mailbox population complete");
    }, listen);

    trackListener(spamReady);
    if (disposed) return;

    // The native completion bridges consume one-shot receivers. Register every
    // frontend listener first so a fast initial import cannot emit its only
    // readiness event before the UI is listening.
    invoke("inbox_email_populated").catch(console.error);
    invoke("sent_email_populated").catch(console.error);
    invoke("spam_email_populated").catch(console.error);
    invoke("inbox_initial_email_populated").catch(console.error);
    invoke("sent_initial_email_populated").catch(console.error);
    invoke("spam_initial_email_populated").catch(console.error);
  })().catch((error) => {
    console.error("Failed to register mailbox sync listeners", error);
  });

  const haltSyncAndClearCache = () => {
    sync.haltAllSync();
    clearCachedEmails(storage);
    state.cachedByFolder.INBOX = [];
    state.cachedByFolder.Sent = [];
    state.cachedByFolder.Spam = [];
    state.cachedByFolder.Trash = [];
    state.totalEmailsByFolder.INBOX = null;
    state.totalEmailsByFolder.Sent = null;
    state.totalEmailsByFolder.Spam = null;
    state.totalEmailsByFolder.Trash = null;
    resetFolderPagination(state, "INBOX");
    resetFolderPagination(state, "Sent");
    resetFolderPagination(state, "Spam");
    resetFolderPagination(state, "Trash");
  };

  async function loadMoreEmailsIfListEndVisible(batchSize = NEXT_BATCH_SIZE) {
    if (state.query.trim() || state.activeFolder === "starred") {
      return;
    }

    const requestedFolderKey = getActiveBackendFolderKey(state);
    const maxAutoLoads = 10;

    for (let attempt = 0; attempt < maxAutoLoads; attempt += 1) {
      if (disposed || getActiveBackendFolderKey(state) !== requestedFolderKey) {
        return;
      }

      const pagination = getFolderPaginationState(state, requestedFolderKey);
      if (
        state.isLoadingEmails ||
        !pagination?.hasMoreEmails ||
        !isMailListNearBottom(dom.mailListEl)
      ) {
        return;
      }

      const previousOffset = pagination.nextOffset;
      await sync.loadMoreEmails(batchSize);

      if (
        getActiveBackendFolderKey(state) !== requestedFolderKey ||
        getFolderPaginationState(state, requestedFolderKey)?.nextOffset ===
          previousOffset
      ) {
        return;
      }
    }
  }

  if (listen) {
    listen("app://open-settings", () => {
      if (!disposed) void openSettings();
    }).then(trackListener).catch(() => {
      // Ignore listener setup failures in non-Tauri contexts.
    });

    listen("app://logged-out", () => {
      if (disposed) return;
      activeSignature = "";
      signatureEditor?.setHtml("");
      composerEditor?.reset();
      cleanup();
      haltSyncAndClearCache();
      window.location.replace("/login.html");
    }).then(trackListener).catch(() => {
      // Ignore listener setup failures in non-Tauri contexts.
    });

    listen("composer://sent", (event) => {
      const sentEmail = event?.payload;
      if (!sentEmail || typeof sentEmail !== "object" || !sentEmail.id) {
        return;
      }

      state.cachedByFolder.Sent = [
        { ...sentEmail, folder: "Sent" },
        ...state.cachedByFolder.Sent.filter((mail) => mail.id !== sentEmail.id),
      ];
      state.totalEmailsByFolder.Sent =
        (state.totalEmailsByFolder.Sent || 0) + 1;
      saveCachedEmails(state, storage);

      if (state.activeFolder === "Sent") {
        renderer.renderList();
      }
      ui.showMessage("Email sent successfully!");
    }).then(trackListener).catch(() => {
      // Ignore listener setup failures in non-Tauri contexts.
    });
  }

  function onPageHide() {
    cleanup();
    haltSyncAndClearCache();
  }
  window.addEventListener("pagehide", onPageHide);

  dom.folderButtons.forEach((button) => {
    button.addEventListener("click", () => {
      sync.clearInitialEmptyRetry();
      state.initialEmptyRetries = 0;
      state.syncProgressPercent = 0;
      state.activeFolder = button.dataset.folder;
      dom.folderButtons.forEach((otherButton) =>
        otherButton.classList.remove("active"),
      );
      button.classList.add("active");
      renderer.renderList();

      if (
        !["INBOX", "Sent", "Spam"].includes(state.activeFolder)
      ) {
        return;
      }

      const folderKey = getActiveBackendFolderKey(state);
      if (state.cachedByFolder[folderKey].length === 0) {
        void sync
          .loadMoreEmails(INITIAL_BATCH_SIZE, { reset: true })
          .then(() => loadMoreEmailsIfListEndVisible());
        return;
      }

      void loadMoreEmailsIfListEndVisible();
    });
  });

  layout.setupLayoutEvents();

  dom.mailListEl.addEventListener("click", (event) => {
    const target = event.target.closest(".mail-item");

    if (!target?.dataset?.id) {
      return;
    }

    state.selectedId = target.dataset.id;
    renderer.renderList();

    const selected = getSelectedEmail();
    if (!selected || !state.query.trim()) {
      synchronizeOpenedEmail(selected);
      return;
    }
    if (
      typeof selected.textBody === "string" ||
      typeof selected.htmlBody === "string"
    ) {
      synchronizeOpenedEmail(selected);
      return;
    }

    const selectedId = selected.id;
    void invoke("fetch_email_by_uid", {
      uid: selected.uid,
      mailbox: selected.folder,
    })
      .then((email) => {
        if (disposed || !state.query.trim()) return;
        const resultIndex = state.searchResults.findIndex(
          (result) => result.id === selectedId,
        );
        if (resultIndex < 0) return;
        state.searchResults[resultIndex] = email;
        state.selectedId = email.id;
        renderer.renderList();
        synchronizeOpenedEmail(email);
      })
      .catch((error) => {
        if (!disposed) {
          ui.showMessage(
            `Could not open this search result: ${getErrorMessage(error)}`,
            true,
          );
        }
      });
  });

  dom.searchInputEl.addEventListener("input", () => {
    search.updateQuery(dom.searchInputEl.value);
  });

  dom.mailListEl.addEventListener("scroll", () => {
    const folderKey = getActiveBackendFolderKey(state);
    const pagination = getFolderPaginationState(state, folderKey);

    if (state.query.trim() || state.isLoadingEmails || !pagination.hasMoreEmails) {
      return;
    }

    if (isMailListNearBottom(dom.mailListEl)) {
      void loadMoreEmailsIfListEndVisible();
    }
  });

  const expandComposerBtn = document.getElementById("expand-compose-btn");
  const aiContextSection = document.getElementById("ai-context-section");
  const aiContextCheckbox = document.getElementById(
    "ai-use-selected-email-context",
  );

  async function openComposerWithDraft(draft, title) {
    await signatureReady;
    const cc = String(draft.cc ?? "").trim();
    const bcc = String(draft.bcc ?? "").trim();
    const isReply = title === "Reply";

    document.getElementById("compose-title").textContent = title;
    dom.composeToInput.value = draft.to ?? "";
    dom.composeCcInput.value = cc;
    dom.composeBccInput.value = bcc;
    dom.composeSubjectInput.value = draft.subject ?? "";
    composerEditor?.reset();
    setComposerHtml(
      dom.composeBodyInput,
      createSignedDraftHtml({
        body: draft.body,
        bodyHtml: draft.bodyHtml,
        signature: activeSignature,
        signatureBeforeBody: isReply || title === "Forward",
      }),
    );
    ccRow?.classList.toggle("hidden", !cc);
    bccRow?.classList.toggle("hidden", !bcc);
    toggleCcBtn?.setAttribute("aria-expanded", String(Boolean(cc)));
    toggleBccBtn?.setAttribute("aria-expanded", String(Boolean(bcc)));
    aiContextSection?.classList.toggle("hidden", !isReply);
    if (!isReply && aiContextCheckbox) {
      aiContextCheckbox.checked = false;
    }
    dom.composeModalEl.classList.remove("hidden");

    const inputToFocus = draft.to ? dom.composeBodyInput : dom.composeToInput;
    inputToFocus.focus();
  }

  function moveEmailToTrash(email) {
    email.folder = "Trash";
    state.selectedId = null;
    renderer.renderList();
    saveCachedEmails(state, storage);
    ui.showMessage("Email moved to Trash.");
  }

  dom.mailReaderEl.addEventListener("click", (event) => {
    const emailLink = event.target?.closest?.("[data-email-link]");
    if (emailLink) {
      event.preventDefault();
      openEmailLink(emailLink.getAttribute("href"));
      return;
    }

    const selected = getSelectedEmail();
    if (!selected) {
      return;
    }

    const attachmentButton = event.target?.closest?.(
      "[data-attachment-part-id]",
    );
    if (attachmentButton) {
      const partId = attachmentButton.dataset.attachmentPartId;
      const idUid = String(selected.id || "").match(/uid-(\d+)$/)?.[1];
      const uid = Number(selected.uid ?? idUid);

      if (!Number.isInteger(uid) || !partId) {
        ui.showMessage("This attachment is not available for preview.", true);
        return;
      }

      attachmentButton.disabled = true;
      attachmentButton.setAttribute("aria-busy", "true");

      void invoke("get_email_attachment", {
        uid,
        mailbox: selected.folder,
        partId,
      })
        .then((response) => {
          showAttachmentPreview(response, {
            uid,
            mailbox: selected.folder,
            partId,
          });
        })
        .catch((error) => {
          const message = getErrorMessage(error);
          console.error("Could not preview email attachment", error);
          ui.showMessage(`Could not preview this attachment: ${message}`, true);
        })
        .finally(() => {
          attachmentButton.disabled = false;
          attachmentButton.removeAttribute("aria-busy");
        });
      return;
    }

    const action = event.target?.closest?.("[data-reader-action]")?.dataset
      .readerAction;

    if (!action) {
      return;
    }

    if (action === "reply") {
      void openComposerWithDraft(createReplyDraft(selected), "Reply");
    } else if (action === "forward") {
      void openComposerWithDraft(createForwardDraft(selected), "Forward");
    } else if (action === "trash") {
      moveEmailToTrash(selected);
    }
  });

  dom.composeBtnEl.addEventListener("click", () => {
    void openComposerWithDraft(
      { to: "", cc: "", bcc: "", subject: "", body: "" },
      "New Message",
    );
  });

  dom.closeComposeBtnEl.addEventListener("click", () => {
    dom.composeModalEl.classList.add("hidden");
  });

  expandComposerBtn?.addEventListener("click", async () => {
    if (typeof createComposerWindow !== "function") {
      ui.showMessage("The separate composer window is unavailable.", true);
      return;
    }

    const title = document.getElementById("compose-title").textContent;
    const selected = getSelectedEmail();
    const storageKey = `riimail.detachedComposer.${Date.now()}`;
    const windowLabel = `composer-${Date.now()}`;
    const draft = {
      title,
      to: dom.composeToInput.value,
      cc: dom.composeCcInput.value,
      bcc: dom.composeBccInput.value,
      subject: dom.composeSubjectInput.value,
      body: getComposerText(dom.composeBodyInput),
      bodyHtml: getComposerHtml(dom.composeBodyInput),
      signature: activeSignature,
      isReply: title === "Reply",
      replyContext:
        title === "Reply" && selected
          ? createQuotedEmailContext(selected)
          : null,
    };

    storage.setItem(storageKey, JSON.stringify(draft));

    try {
      await createComposerWindow({
        label: windowLabel,
        options: {
          url: `/index.html?composerWindow=1#${encodeURIComponent(storageKey)}`,
          title: title || "New Message",
          width: 900,
          height: 720,
          minWidth: 680,
          minHeight: 520,
          center: true,
          focus: true,
          resizable: true,
          decorations: true,
        },
      });
      dom.composeModalEl.classList.add("hidden");
    } catch (error) {
      storage.removeItem(storageKey);
      console.error("Could not open composer window", error);
      ui.showMessage("Could not open the composer in a new window.", true);
    }
  });

  dom.composeModalEl.addEventListener("click", (e) => {
    if (e.target === dom.composeModalEl) {
      dom.composeModalEl.classList.add("hidden");
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!dom.settingsModalEl?.classList.contains("hidden")) {
      closeSettings();
      return;
    }
    dom.composeModalEl.classList.add("hidden");
  });

  const toggleCcBtn = document.getElementById("toggle-cc-btn");
  const toggleBccBtn = document.getElementById("toggle-bcc-btn");

  const ccRow = document.getElementById("compose-cc-row");
  const bccRow = document.getElementById("compose-bcc-row");

  toggleCcBtn?.addEventListener("click", () => {
    ccRow.classList.toggle("hidden");
    const isExpanded = !ccRow.classList.contains("hidden");
    toggleCcBtn.setAttribute("aria-expanded", String(isExpanded));

    if (isExpanded) {
      document.getElementById("compose-cc").focus();
    }
  });

  toggleBccBtn?.addEventListener("click", () => {
    bccRow.classList.toggle("hidden");
    const isExpanded = !bccRow.classList.contains("hidden");
    toggleBccBtn.setAttribute("aria-expanded", String(isExpanded));

    if (isExpanded) {
      document.getElementById("compose-bcc").focus();
    }
  });

  dom.sendComposeBtnEl.addEventListener("click", async () => {
    const toEmails = dom.composeToInput.value
      .split(/[,;]/)
      .map((e) => e.trim())
      .filter(Boolean);
    const ccEmails = dom.composeCcInput.value
      .split(/[,;]/)
      .map((e) => e.trim())
      .filter(Boolean);
    const bccEmails = dom.composeBccInput.value
      .split(/[,;]/)
      .map((e) => e.trim())
      .filter(Boolean);

    const subject = dom.composeSubjectInput.value.trim();
    const bodyText = getAuthoredComposerText(dom.composeBodyInput);

    if (toEmails.length === 0) {
      ui.showMessage("Recipient email is required.", true);
      return;
    }

    if (!subject || !bodyText) {
      ui.showMessage("Subject and body are required.", true);
      return;
    }

    try {
      ui.showMessage("Sending email...");

      const sentEmail = await invoke("send_email", {
        to: toEmails.map((email) => ["", email]),
        cc: ccEmails.map((ccEmail) => ["", ccEmail]),
        bcc: bccEmails.map((bccEmail) => ["", bccEmail]),
        subject,
        body: createComposerHtmlBody(getComposerHtml(dom.composeBodyInput)),
        contentType: "text/html; charset=utf-8",
      });

      if (sentEmail && typeof sentEmail === "object" && sentEmail.id) {
        state.cachedByFolder.Sent = [
          { ...sentEmail, folder: "Sent" },
          ...state.cachedByFolder.Sent.filter((mail) => mail.id !== sentEmail.id),
        ];
        state.totalEmailsByFolder.Sent =
          (state.totalEmailsByFolder.Sent || 0) + 1;
        saveCachedEmails(state, storage);
      }

      ui.showMessage("Email sent successfully!");

      dom.composeModalEl.classList.add("hidden");

      dom.composeToInput.value = "";
      dom.composeCcInput.value = "";
      dom.composeBccInput.value = "";
      dom.composeSubjectInput.value = "";
      composerEditor?.reset();
      ccRow?.classList.add("hidden");
      bccRow?.classList.add("hidden");
      toggleCcBtn?.setAttribute("aria-expanded", "false");
      toggleBccBtn?.setAttribute("aria-expanded", "false");

      state.activeFolder = "Sent";
      dom.folderButtons.forEach((button) =>
        button.classList.toggle("active", button.dataset.folder === "Sent"),
      );
      renderer.renderList();
    } catch (error) {
      console.error(error);
      ui.showMessage(`Error sending email: ${getErrorMessage(error)}`, true);
    }
  });

  dom.refreshBtnEl.addEventListener("click", async () => {
    try {
      const { newCount, totalEmails } = await sync.refreshActiveMailbox();

      if (typeof totalEmails === "number") {
        const noun = totalEmails === 1 ? "email" : "emails";
        ui.showMessage(`Mailbox refreshed. ${totalEmails} total ${noun}.`);
      } else if (newCount > 0) {
        ui.showMessage(
          `Mailbox refreshed. ${newCount} new email${newCount === 1 ? "" : "s"}.`,
        );
      } else {
        ui.showMessage("Mailbox refreshed. No new emails.");
      }
    } catch (error) {
      ui.showMessage(
        `Failed to refresh mailbox: ${getErrorMessage(error)}`,
        true,
      );
    }
  });

  const aiPanel = dom.aiAssistantPanelEl;

  dom.openAiAssistantBtnEl?.addEventListener("click", () => {
    aiPanel?.classList.remove("hidden");
  });

  document
    .getElementById("close-ai-assistant-btn")
    ?.addEventListener("click", () => {
      aiPanel?.classList.add("hidden");
    });

  const generateBtn = document.getElementById("generate-email-btn");

  generateBtn?.addEventListener("click", async () => {
    const prompt = document.getElementById("ai-email-prompt").value;

    if (!prompt.trim()) return;

    const status = document.getElementById("generate-email-status");

    try {
      const useSelectedEmailContext = document.getElementById(
        "ai-use-selected-email-context",
      )?.checked;
      const selected = getSelectedEmail();

      if (useSelectedEmailContext && !selected) {
        status.textContent = "Select an email to use it as reply context.";
        return;
      }

      const quotedEmailContext = useSelectedEmailContext
        ? createQuotedEmailContext(selected)
        : null;

      status.textContent = "Generating draft...";

      const email = await invoke("email_generator", {
        thoughts: prompt,
        context: quotedEmailContext,
      });

      dom.composeToInput.value = email.to ?? "";
      dom.composeCcInput.value = email.cc ?? "";
      dom.composeBccInput.value = email.bcc ?? "";
      ccRow?.classList.toggle("hidden", !dom.composeCcInput.value.trim());
      bccRow?.classList.toggle("hidden", !dom.composeBccInput.value.trim());

      document.getElementById("compose-subject").value = email.subject ?? "";

      const currentSignature = getComposerSignatureHtml(dom.composeBodyInput);
      composerEditor?.reset();
      setComposerHtml(
        dom.composeBodyInput,
        createGeneratedDraftHtml({
          body: email.body,
          signature: currentSignature ?? "",
          trailingContent: quotedEmailContext,
        }),
      );

      status.textContent = "Draft inserted into composer";
    } catch (err) {
      status.textContent = "Failed to generate draft";
      console.error(err);
    }
  });

  dom.spamCheckBtnEl.addEventListener("click", async () => {
    const selected = getSelectedEmail();

    if (!selected) {
      ui.showMessage("Select an email first.", true);
      return;
    }

    try {
      const rating = await invoke("rater", {
        subject: selected.subject,
        emailFrom: selected.emailFrom,
        body: selected.body,
      });

      ui.showMessage(formatSpamRatingResponse(rating));
    } catch (error) {
      ui.showMessage(formatSpamRatingError(error), true);
    }
  });

  hydrateFolderCachesFromStorage(state, storage);
  layout.syncLayoutState();

  if (getEmails(state).length > 0) {
    renderer.renderList();
  }

  (async () => {
    console.log("Starts the initial app");
    ui.setSyncUiState(true, "Syncing mailbox...", 0);

    state.isAppReady = true;

    let initialPageRendered = false;
    try {
      initialPageRendered = await sync.runInitialSync();
    } catch (error) {
      if (!disposed) {
        console.error("Initial mailbox sync failed", error);
        ui.showMessage("Unable to sync mailbox. You can retry with Refresh.", true);
        ui.setSyncUiState(false);
      }
    } finally {
      if (!disposed) {
        // When the DB is still being populated, inboxReady owns dismissal so
        // the overlay and the first rendered list swap in the same turn.
        if (initialPageRendered) ui.setSyncUiState(false);
        await notifications.initialSyncComplete();
      }
    }
  })();
}
