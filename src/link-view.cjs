'use strict';
const {MarkdownRenderChild, Notice} = require('obsidian');
const {parseLink, keyOf, displayName, publicError} = require('./reference.cjs');
const {waitFor} = require('./runtime.cjs');
const SELECTOR = 'a[href^="obsidian://cloud-reference?"]';

// Obsidian renders a note in sections. All sections in a window can use the
// same viewport observer, including sections added after the initial render.
function observeName(plugin, anchor, onVisible, doc) {
  const Observer = doc.defaultView?.IntersectionObserver;
  if (!Observer) return;
  plugin.nameObservers ??= new WeakMap();
  let group = plugin.nameObservers.get(doc);
  if (!group) {
    const callbacks = new Map();
    const observer = new Observer(entries => {
      for (const entry of entries) if (entry.isIntersecting) callbacks.get(entry.target)?.();
    });
    group = {observer, callbacks};
    plugin.nameObservers.set(doc, group);
  }
  const stop = () => {
    if (!group.callbacks.delete(anchor)) return;
    group.observer.unobserve(anchor);
    if (!group.callbacks.size) {
      group.observer.disconnect();
      plugin.nameObservers.delete(doc);
    }
  };
  group.callbacks.set(anchor, () => { stop(); onVisible(); });
  group.observer.observe(anchor);
  return stop;
}

class LinkChild extends MarkdownRenderChild {
  constructor(element, plugin) {
    super(element); this.plugin = plugin; this.life = new AbortController(); this.bindings = [];
    plugin.renderChildren.add(this);
  }
  owns({anchor, href}) {
    return this.plugin.linkOwners.get(anchor) === this && anchor.getAttribute('href') === href;
  }
  valid(binding) {
    return !this.life.signal.aborted && !this.plugin.closed && binding.anchor.isConnected && this.owns(binding);
  }
  refresh(binding, priority = false) {
    const signal = this.namesLife?.signal;
    if (!signal || signal.aborted || !this.plugin.settings.dynamicNames || !this.valid(binding) || binding.pending === signal) return;
    const {anchor, ref} = binding;
    const render = current => {
      if (!anchor.childElementCount && anchor.textContent === binding.renderedLabel) {
        const label = displayName(binding.sourceLabel, ref, current.name);
        if (label !== binding.renderedLabel) anchor.textContent = binding.renderedLabel = label;
      }
      if (current.path !== binding.renderedTitle && anchor.getAttribute('title') === binding.renderedTitle) {
        anchor.title = current.path; binding.renderedTitle = anchor.getAttribute('title');
      }
    };
    const cached = this.plugin.service.cache.peek(binding.key);
    if (cached) { render(cached); return; }
    binding.pending = signal;
    const load = requestSignal => this.plugin.resolve(ref, {signal: requestSignal});
    let work;
    try { work = priority ? load(signal) : this.plugin.names.get(binding.key, load, signal); }
    catch (error) { work = Promise.reject(error); }
    const canRender = () => !signal.aborted && this.plugin.settings.dynamicNames && this.valid(binding);
    waitFor(Promise.resolve(work), signal).then(current => {
      if (canRender()) render(current);
    }).catch(error => {
      if (error?.code === 'busy' || !canRender()) return;
      if (anchor.getAttribute('title') === binding.renderedTitle) {
        anchor.title = `${ref.path} · ${publicError(error)}`; binding.renderedTitle = anchor.getAttribute('title');
      }
    }).finally(() => { if (binding.pending === signal) binding.pending = null; });
  }
  restore(binding) {
    if (!this.owns(binding)) return;
    const {anchor} = binding;
    if (binding.sourceLabel !== binding.renderedLabel && !anchor.childElementCount && anchor.textContent === binding.renderedLabel) {
      anchor.textContent = binding.renderedLabel = binding.sourceLabel;
    }
    if (binding.sourceTitle !== binding.renderedTitle && anchor.getAttribute('title') === binding.renderedTitle) {
      if (binding.sourceTitle === null) anchor.removeAttribute('title'); else anchor.setAttribute('title', binding.sourceTitle);
      binding.renderedTitle = binding.sourceTitle;
    }
  }
  setDynamicNames(enabled) {
    if (!enabled) {
      this.namesLife?.abort();
      this.namesLife = null;
      for (const binding of this.bindings) {
        binding.stopObserving?.();
        binding.stopObserving = null;
        this.restore(binding);
      }
      return;
    }
    if (this.namesLife || this.life.signal.aborted || this.plugin.closed) return;
    this.namesLife = new AbortController();
    for (const binding of this.bindings) {
      if (binding.sourceLabel === binding.ref.name && !binding.anchor.childElementCount) {
        binding.stopObserving = observeName(this.plugin, binding.anchor, () => {
          binding.stopObserving = null;
          this.refresh(binding);
        }, this.containerEl.ownerDocument);
      }
    }
  }
  onload() {
    if (this.plugin.closed || this.life.signal.aborted) return;
    const owners = this.plugin.linkOwners;
    for (const anchor of this.containerEl.querySelectorAll(SELECTOR)) {
      if (owners.has(anchor)) continue;
      const href = anchor.getAttribute('href'); let ref;
      try { ref = parseLink(href); } catch { continue; }
      const binding = {anchor, ref, href, key: keyOf(ref), sourceLabel: anchor.textContent, renderedLabel: anchor.textContent,
        sourceTitle: anchor.getAttribute('title'), renderedTitle: anchor.getAttribute('title'),
        hadClass: Boolean(anchor.classList.contains?.('cr-link')), listeners: []};
      owners.set(anchor, this); this.bindings.push(binding); anchor.classList.add('cr-link');
      const click = event => {
        if (!this.valid(binding)) return;
        event.preventDefault(); event.stopPropagation();
        Promise.resolve().then(() => this.valid(binding) && this.plugin.open(ref)).catch(error => {
          if (this.valid(binding)) new Notice(publicError(error));
        });
      };
      const menu = event => { if (this.valid(binding)) { event.preventDefault(); event.stopPropagation(); this.plugin.menu(ref, event); } };
      const hover = () => this.refresh(binding, true);
      for (const [type, fn] of [['click', click], ['contextmenu', menu], ['mouseenter', hover]]) {
        anchor.addEventListener(type, fn); binding.listeners.push(() => anchor.removeEventListener(type, fn));
      }
    }
    if (this.plugin.settings.dynamicNames && this.bindings.length) this.setDynamicNames(true);
  }
  onunload() {
    this.plugin.renderChildren.delete(this); this.life.abort(); this.setDynamicNames(false);
    for (const binding of this.bindings) {
      const {anchor} = binding;
      for (const remove of binding.listeners) remove();
      if (this.plugin.linkOwners.get(anchor) !== this) continue;
      this.plugin.linkOwners.delete(anchor);
      if (!binding.hadClass) anchor.classList.remove('cr-link');
    }
    this.bindings = [];
  }
}
module.exports = {LinkChild};
