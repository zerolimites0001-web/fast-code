import { ensureModelsDevCatalog, fetchProviderModels } from '../providers/metadata.js';
import { listModelsDevProviders } from '../providers/models-dev-providers.js';
import { mergeCustomModels } from '../providers/custom-models.js';
import { listAllProviders, resolveApiKey, resolveProvider } from '../providers/registry.js';
import { saveConfig } from '../storage/config.js';
import { formatModelPricing, formatTokens, truncateAnsi } from '../utils/format.js';
import { compositeCenteredModal, renderSelectableList } from './overlay-base.js';
import { c, paint, SPINNER_COLORS, SPINNER_FRAMES } from './theme.js';

export class ConnectWizardModal {
  constructor(app) {
    this.app = app;
    this.step = 'pick-provider'; // 'pick-provider' | 'custom-form' | 'api-key' | 'testing' | 'pick-model'
    this.providers = listAllProviders(app.state.config);
    this.providerFilter = '';
    this.modelsDevLoading = true;
    this.modelsDevError = '';
    this.idx = Math.max(0, this.providers.findIndex((p) => p.id === app.state.provider.id));
    this.loadModelsDevProviders();
    this.customField = 0;
    this.customDraft = {
      id: '',
      label: '',
      protocol: 'openai', // openai | anthropic | google
      baseUrl: '',
      defaultModel: '',
    };
    this.selectedProvider = null;
    this.apiKeyInput = '';
    this.showKey = false;
    this.errorMsg = '';
    this.models = [];
    this.modelFilter = '';
    this.modelIdx = 0;
  }

  getFilteredProviders() {
    const query = this.providerFilter.trim().toLowerCase();
    if (!query) return this.providers;
    return this.providers.filter((provider) => `${provider.id} ${provider.label} ${provider.badge || ''}`.toLowerCase().includes(query));
  }

  async loadModelsDevProviders(force = false) {
    this.modelsDevLoading = true;
    this.app.render();
    try {
      const catalog = await ensureModelsDevCatalog(force);
      const dynamic = listModelsDevProviders(catalog);
      const existing = new Set(this.providers.map((provider) => provider.id));
      this.providers.push(...dynamic.filter((provider) => !existing.has(provider.id)));
      this.providers.sort((a, b) => a.label.localeCompare(b.label));
      this.idx = Math.max(0, this.providers.findIndex((provider) => provider.id === this.app.state.provider.id));
      this.modelsDevError = dynamic.length ? '' : 'No additional compatible endpoints were found in the cached models.dev catalog.';
    } catch (error) {
      this.modelsDevError = error.message || 'Could not load models.dev providers.';
    } finally {
      this.modelsDevLoading = false;
      this.app.render();
    }
  }

  async selectProvider(provider) {
    if (provider.isModelsDev && provider.needsEndpoint) {
      this.customDraft = {
        id: provider.id,
        label: provider.label,
        protocol: provider.protocol,
        baseUrl: '',
        defaultModel: provider.defaultModel,
      };
      this.customField = 3;
      this.errorMsg = `models.dev lists ${provider.label}, but does not publish an API URL. Enter the provider's compatible endpoint.`;
      this.step = 'custom-form';
      return;
    }
    if (provider.isModelsDev) {
      this.app.state.config.customProviders[provider.id] = {
        label: provider.label,
        protocol: provider.protocol,
        baseUrl: provider.baseUrl,
        defaultModel: provider.defaultModel,
        modelsEndpoint: provider.modelsEndpoint,
        envKeys: provider.envKeys,
        requiresKey: provider.requiresKey,
        notes: provider.notes,
        source: 'models.dev',
      };
      await saveConfig(this.app.state.config);
      this.providers = listAllProviders(this.app.state.config);
      provider = resolveProvider(provider.id, this.app.state.config);
    }
    this.selectedProvider = provider;
    this.apiKeyInput = '';
    this.step = 'api-key';
  }

  getFilteredModels() {
    const q = this.modelFilter.trim().toLowerCase();
    if (!q) return this.models;
    return this.models.filter((m) => m.id.toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q));
  }

  async handleKey(ev) {
    if (ev.name === 'escape') {
      if (this.step === 'pick-provider') return 'close';
      if (this.step === 'custom-form' || this.step === 'api-key') {
        this.step = 'pick-provider';
        this.errorMsg = '';
        return;
      }
      if (this.step === 'pick-model') {
        this.step = 'api-key';
        return;
      }
      return 'close';
    }

    if (this.step === 'pick-provider') {
      const filtered = this.getFilteredProviders();
      const total = filtered.length + 1; // last item = + Add Custom Provider
      if (ev.name === 'up') this.idx = (this.idx - 1 + total) % total;
      else if (ev.name === 'down') this.idx = (this.idx + 1) % total;
      else if (ev.name === 'backspace') {
        this.providerFilter = this.providerFilter.slice(0, -1);
        this.idx = 0;
      } else if (ev.name === 'text' || ev.name === 'paste') {
        this.providerFilter += ev.text.replace(/[\r\n]/g, '');
        this.idx = 0;
      } else if (ev.ctrl && ev.name === 'r') {
        this.loadModelsDevProviders(true);
      } else if (ev.name === 'enter') {
        this.errorMsg = '';
        if (this.idx === filtered.length) {
          this.step = 'custom-form';
          this.customField = 0;
        } else if (filtered[this.idx]) {
          await this.selectProvider(filtered[this.idx]);
        }
      }
      return;
    }

    if (this.step === 'custom-form') {
      const fields = ['id', 'label', 'protocol', 'baseUrl', 'defaultModel'];
      const key = fields[this.customField];
      if (ev.name === 'up' || (ev.name === 'tab' && ev.shift)) {
        this.customField = (this.customField - 1 + fields.length) % fields.length;
      } else if (ev.name === 'down' || ev.name === 'tab') {
        this.customField = (this.customField + 1) % fields.length;
      } else if (key === 'protocol') {
        if (ev.name === 'left' || ev.name === 'right' || (ev.name === 'text' && ev.text === ' ')) {
          const protos = ['openai', 'anthropic', 'google'];
          const cur = protos.indexOf(this.customDraft.protocol);
          this.customDraft.protocol = protos[(cur + 1) % protos.length];
        }
      } else if (ev.name === 'backspace') {
        this.customDraft[key] = this.customDraft[key].slice(0, -1);
      } else if (ev.name === 'text' || ev.name === 'paste') {
        this.customDraft[key] += ev.text.replace(/[\r\n]/g, '');
      } else if (ev.name === 'enter') {
        if (this.customField < fields.length - 1) {
          this.customField++;
        } else {
          const cid = this.customDraft.id.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
          const baseUrl = this.customDraft.baseUrl.trim();
          if (!cid || !baseUrl) {
            this.errorMsg = 'Provider ID and Base URL are required.';
            return;
          }
          this.app.state.config.customProviders[cid] = {
            label: this.customDraft.label.trim() || cid,
            protocol: this.customDraft.protocol,
            baseUrl,
            defaultModel: this.customDraft.defaultModel.trim(),
            requiresKey: true,
          };
          await saveConfig(this.app.state.config);
          this.providers = listAllProviders(this.app.state.config);
          this.selectedProvider = resolveProvider(cid, this.app.state.config);
          this.apiKeyInput = '';
          this.errorMsg = '';
          this.step = 'api-key';
        }
      }
      return;
    }

    if (this.step === 'api-key') {
      if (ev.ctrl && ev.name === 'v') return; // handled by paste event
      if (ev.ctrl && ev.name === 'r') {
        this.showKey = !this.showKey;
        return;
      }
      if (ev.name === 'backspace') {
        this.apiKeyInput = this.apiKeyInput.slice(0, -1);
      } else if (ev.name === 'text' || ev.name === 'paste') {
        this.apiKeyInput += ev.text.replace(/[\r\n]/g, '').trim();
      } else if (ev.name === 'enter') {
        await this.testAndFetchModels();
      }
      return;
    }

    if (this.step === 'pick-model') {
      const list = this.getFilteredModels();
      if (ev.name === 'up') this.modelIdx = Math.max(0, this.modelIdx - 1);
      else if (ev.name === 'down') this.modelIdx = Math.min(Math.max(0, list.length - 1), this.modelIdx + 1);
      else if (ev.name === 'backspace') {
        this.modelFilter = this.modelFilter.slice(0, -1);
        this.modelIdx = 0;
      } else if (ev.name === 'text' || ev.name === 'paste') {
        this.modelFilter += ev.text.replace(/[\r\n]/g, '');
        this.modelIdx = 0;
      } else if (ev.name === 'enter') {
        const picked = list[this.modelIdx];
        const modelId = picked?.id || this.modelFilter.trim() || this.selectedProvider.defaultModel;
        if (!modelId) return;
        await this.app.applyProviderAndModel(this.selectedProvider.id, modelId, picked || null);
        return 'close';
      }
    }
  }

  async testAndFetchModels() {
    const p = this.selectedProvider;
    const entered = this.apiKeyInput.trim();
    const existing = resolveApiKey(p, this.app.state.config);
    const keyToUse = entered || existing;

    if (p.requiresKey && !keyToUse) {
      this.errorMsg = `API key required (${p.envKeys?.join(' / ') || 'paste key'}).`;
      return;
    }

    if (entered) {
      this.app.state.config.apiKeys[p.id] = entered;
      await saveConfig(this.app.state.config);
    }

    this.step = 'testing';
    this.errorMsg = '';
    this.app.render();

    try {
      const models = await fetchProviderModels(p, keyToUse, { force: true });
      const merged = mergeCustomModels(models, this.app.state.config, p.id);
      this.models = merged.length ? merged : p.defaultModel ? [{ id: p.defaultModel, name: p.defaultModel }] : [];
      const curDefault = this.app.state.config.defaultModels?.[p.id] || p.defaultModel;
      const foundIdx = this.models.findIndex((m) => m.id === curDefault);
      this.modelIdx = foundIdx >= 0 ? foundIdx : 0;
      this.modelFilter = '';
      this.step = 'pick-model';
    } catch (err) {
      if (p.defaultModel && !p.requiresKey) {
        this.models = mergeCustomModels([{ id: p.defaultModel, name: p.defaultModel }], this.app.state.config, p.id);
        this.step = 'pick-model';
      } else {
        this.errorMsg = `Connection failed: ${err.message}`;
        this.step = 'api-key';
      }
    }
  }

  render(baseLines, screenW, screenH, tick) {
    const modalW = Math.min(screenW - 4, 80);
    const innerW = modalW - 4;
    const lines = [];

    if (this.step === 'pick-provider') {
      lines.push(paint(c.muted, 'Select a provider discovered from models.dev, a saved provider, or add a custom endpoint:'));
      lines.push(`${paint(c.muted, 'Filter:')} ${paint(c.bright, this.providerFilter)}${paint(c.brand, '▌')}`);
      const filteredProviders = this.getFilteredProviders();
      const items = [
        ...filteredProviders,
        { id: '__custom__', label: '+ Add Custom Provider', badge: 'OpenAI / Anthropic / Google', isAdd: true },
      ];
      const listLines = renderSelectableList(items, this.idx, Math.min(11, screenH - 13), innerW, (p) => {
        if (p.isAdd) {
          return `${paint(c.brand + c.bold, p.label.padEnd(22))} ${paint(c.muted, p.badge)}`;
        }
        const hasKey = !p.requiresKey || Boolean(resolveApiKey(p, this.app.state.config));
        const dot = hasKey ? paint(c.ok, '● connected') : paint(c.muted, '○ setup    ');
        const active = p.id === this.app.state.provider.id ? paint(c.accent, ' [active]') : '';
        return truncateAnsi(
          `${paint(c.bright + c.bold, p.label.padEnd(18))} ${dot}  ${paint(p.needsEndpoint ? c.warn : c.muted, p.needsEndpoint ? 'API URL required' : p.badge)}${active}`,
          innerW - 2
        );
      });
      lines.push(...listLines);
      if (this.modelsDevLoading) lines.push(paint(c.accent, 'Refreshing provider catalog from models.dev…'));
      else if (this.modelsDevError) lines.push(paint(c.muted, truncateAnsi(this.modelsDevError, innerW)));
      lines.push('');
      lines.push(paint(c.muted, 'Type to filter · ↑/↓ navigate · Enter select · Ctrl+R refresh catalog · Esc close'));
    } else if (this.step === 'custom-form') {
      lines.push(paint(c.accent + c.bold, 'Add Custom Provider'));
      lines.push('');
      const fields = [
        { k: 'id', label: 'Provider ID     ', hint: 'e.g. vllm, fireworks, together' },
        { k: 'label', label: 'Display Name    ', hint: 'e.g. My Local vLLM' },
        { k: 'protocol', label: 'API Protocol    ', hint: '←/→ toggle: openai | anthropic | google' },
        { k: 'baseUrl', label: 'Base URL        ', hint: 'e.g. https://api.together.xyz/v1' },
        { k: 'defaultModel', label: 'Default Model   ', hint: 'e.g. meta-llama/Llama-3.3-70B' },
      ];
      fields.forEach((f, idx) => {
        const active = idx === this.customField;
        const val = this.customDraft[f.k] || paint(c.muted, f.hint);
        const pointer = active ? paint(c.brand + c.bold, '▸ ') : '  ';
        lines.push(truncateAnsi(`${pointer}${paint(active ? c.accent : c.muted, f.label)} ${val}${active && f.k !== 'protocol' ? paint(c.brand, '▌') : ''}`, innerW));
      });
      if (this.errorMsg) {
        lines.push('');
        lines.push(paint(c.err, this.errorMsg));
      }
      lines.push('');
      lines.push(paint(c.muted, 'Tab/↑/↓ field · ←/→ protocol · Enter next/save · Esc back'));
    } else if (this.step === 'api-key') {
      const p = this.selectedProvider;
      const existing = resolveApiKey(p, this.app.state.config);
      lines.push(`${paint(c.accent + c.bold, p.label)} ${paint(c.muted, `(${p.baseUrl})`)}`);
      lines.push(paint(c.muted, p.notes || ''));
      lines.push('');
      if (existing) {
        lines.push(paint(c.ok, `● Existing key detected (${existing.slice(0, 6)}...${existing.slice(-4)}). Press Enter to test & keep, or paste new key:`));
      } else if (!p.requiresKey) {
        const hint = p.id === 'ollama'
          ? 'Local server — API key optional.'
          : 'API key optional — public/free models may be available.';
        lines.push(paint(c.ok, `● ${hint} Press Enter to connect & load models.`));
      } else {
        lines.push(paint(c.text, `Paste API key (${p.envKeys?.join(' or ') || 'Bearer token'}):`));
      }
      const masked = this.showKey ? this.apiKeyInput : '•'.repeat(this.apiKeyInput.length);
      lines.push(`  ${paint(c.brand, 'Key:')} ${paint(c.bright, masked)}${paint(c.brand, '▌')}`);
      if (this.errorMsg) {
        lines.push('');
        lines.push(paint(c.err, truncateAnsi(this.errorMsg, innerW)));
      }
      lines.push('');
      lines.push(paint(c.muted, 'Paste key · Ctrl+R reveal · Enter test & fetch /models · Esc back'));
    } else if (this.step === 'testing') {
      const frame = SPINNER_FRAMES[tick % SPINNER_FRAMES.length];
      const col = SPINNER_COLORS[tick % SPINNER_COLORS.length];
      lines.push('');
      lines.push(`  ${paint(col + c.bold, frame)} ${paint(c.bright, `Connecting to ${this.selectedProvider.label} & fetching /models metadata...`)}`);
      lines.push('');
    } else if (this.step === 'pick-model') {
      const filtered = this.getFilteredModels();
      lines.push(`${paint(c.ok, '● Connected!')} ${paint(c.muted, `${this.models.length} models loaded. Filter:`)} ${paint(c.bright, this.modelFilter)}${paint(c.brand, '▌')}`);
      lines.push('');
      const listLines = renderSelectableList(filtered, this.modelIdx, Math.min(12, screenH - 12), innerW, (m) => {
        const ctx = m.contextLength ? formatTokens(m.contextLength) : '?';
        const price = m.pricing ? formatModelPricing(m.pricing) : '';
        const think = m.reasoning ? paint(c.violet, ' [reasoning]') : '';
        return truncateAnsi(`${paint(c.bright, m.id)} ${paint(c.muted, `ctx:${ctx}`)} ${paint(c.muted, price)}${think}`, innerW - 2);
      });
      lines.push(...listLines);
      lines.push('');
      lines.push(paint(c.muted, 'Type to filter · ↑/↓ select · Enter activate model · Esc back'));
    }

    return compositeCenteredModal(baseLines, screenW, screenH, {
      title: 'Connect Provider Wizard',
      rightTitle: this.step,
      lines,
      width: modalW,
    });
  }
}
