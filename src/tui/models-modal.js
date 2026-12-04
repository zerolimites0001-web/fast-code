import { fetchProviderModels } from '../providers/metadata.js';
import { mergeCustomModels } from '../providers/custom-models.js';
import { resolveApiKey } from '../providers/registry.js';
import { formatModelPricing, formatTokens, truncateAnsi } from '../utils/format.js';
import { compositeCenteredModal, renderSelectableList } from './overlay-base.js';
import { c, paint, SPINNER_COLORS, SPINNER_FRAMES } from './theme.js';
import { CustomModelModal } from './custom-model-modal.js';

export class ModelsPickerModal {
  constructor(app) {
    this.app = app;
    this.models = [];
    this.filter = '';
    this.idx = 0;
    this.loading = true;
    this.error = '';
    this.load(false);
  }

  async load(force = false) {
    this.loading = true;
    this.error = '';
    this.app.render();
    try {
      const apiKey = resolveApiKey(this.app.state.provider, this.app.state.config);
      const list = await fetchProviderModels(this.app.state.provider, apiKey, { force });
      this.models = mergeCustomModels(list, this.app.state.config, this.app.state.provider.id);
      const curIdx = this.models.findIndex((m) => m.id === this.app.state.model);
      this.idx = curIdx >= 0 ? curIdx : 0;
    } catch (err) {
      this.error = err.message;
      // Custom models stay usable even when the provider /models endpoint fails.
      this.models = mergeCustomModels([], this.app.state.config, this.app.state.provider.id);
    } finally {
      this.loading = false;
      this.app.render();
    }
  }

  getFiltered() {
    const q = this.filter.trim().toLowerCase();
    const base = q
      ? this.models.filter((m) => m.id.toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q))
      : this.models;
    return [...base, { id: '__custom_model__', isCustomAdd: true, name: '+ Add custom model ID' }];
  }

  async handleKey(ev) {
    if (ev.name === 'escape') return 'close';
    if (ev.ctrl && ev.name === 'r') {
      await this.load(true);
      return;
    }
    if (ev.ctrl && ev.name === 'n') {
      this.app.activeModal = new CustomModelModal(this.app, { modelId: this.filter.trim() });
      return;
    }
    const list = this.getFiltered();
    if (ev.name === 'up') this.idx = Math.max(0, this.idx - 1);
    else if (ev.name === 'down') this.idx = Math.min(Math.max(0, list.length - 1), this.idx + 1);
    else if (ev.name === 'backspace') {
      this.filter = this.filter.slice(0, -1);
      this.idx = 0;
    } else if (ev.name === 'text' || ev.name === 'paste') {
      this.filter += ev.text.replace(/[\r\n]/g, '');
      this.idx = 0;
    } else if (ev.name === 'enter') {
      const picked = list[this.idx];
      if (picked?.isCustomAdd) {
        this.app.activeModal = new CustomModelModal(this.app, { modelId: this.filter.trim() });
        return;
      }
      const modelId = picked?.id || this.filter.trim();
      if (!modelId) return;
      await this.app.applyProviderAndModel(this.app.state.provider.id, modelId, picked || null);
      return 'close';
    }
  }

  render(baseLines, screenW, screenH, tick) {
    const modalW = Math.min(screenW - 4, 84);
    const innerW = modalW - 4;
    const lines = [];

    lines.push(
      `${paint(c.accent + c.bold, this.app.state.provider.label)} ${paint(c.muted, 'Search:')} ${paint(c.bright, this.filter)}${paint(c.brand, '▌')}`
    );
    lines.push('');

    if (this.loading) {
      const frame = SPINNER_FRAMES[tick % SPINNER_FRAMES.length];
      lines.push(`  ${paint(SPINNER_COLORS[tick % SPINNER_COLORS.length], frame)} ${paint(c.text, 'Loading models & metadata...')}`);
    } else if (this.error) {
      lines.push(paint(c.err, `Error: ${truncateAnsi(this.error, innerW - 8)}`));
      lines.push(paint(c.muted, 'Tip: Ctrl+N registers a custom model ID manually, or fix the API key with Ctrl+K.'));
    } else {
      const filtered = this.getFiltered();
      const rows = renderSelectableList(filtered, this.idx, Math.min(13, screenH - 12), innerW, (m) => {
        if (m.isCustomAdd) return paint(c.brand + c.bold, m.name);
        const active = m.id === this.app.state.model ? paint(c.ok, ' ✓') : '';
        const ctx = m.contextLength ? formatTokens(m.contextLength) : '?';
        const price = m.pricing ? formatModelPricing(m.pricing) : '';
        const think = m.reasoning ? paint(c.violet, ' [reasoning]') : '';
        const custom = m.custom ? paint(c.brand, ' [custom]') : '';
        return truncateAnsi(
          `${paint(c.bright, m.id)}${active} ${paint(c.muted, `ctx:${ctx}`)} ${paint(c.muted, price)}${think}${custom}`,
          innerW - 2
        );
      });
      lines.push(...rows);
    }

    lines.push('');
    lines.push(
      paint(c.muted, 'Type to filter · ↑/↓ move · Enter switch · Ctrl+N custom model · Ctrl+R refresh · Esc close')
    );

    return compositeCenteredModal(baseLines, screenW, screenH, {
      title: 'Models & Metadata',
      rightTitle: `${this.models.length} models`,
      lines,
      width: modalW,
    });
  }
}
