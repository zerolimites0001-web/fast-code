import { getModelMetadata } from '../providers/metadata.js';
import { removeCustomModel, saveCustomModel } from '../providers/custom-models.js';
import { resolveApiKey } from '../providers/registry.js';
import { saveConfig } from '../storage/config.js';
import { truncateAnsi } from '../utils/format.js';
import { compositeCenteredModal } from './overlay-base.js';
import { c, paint, SPINNER_COLORS, SPINNER_FRAMES } from './theme.js';

const FIELDS = ['id', 'contextLength', 'maxOutputTokens', 'reasoning', 'vision'];

export class CustomModelModal {
  constructor(app, { modelId = '', onSaved = null } = {}) {
    this.app = app;
    this.field = 0;
    this.loading = false;
    this.status = '';
    this.error = '';
    this.onSaved = onSaved;
    const existing = modelId
      ? app.state.config.customModels?.[app.state.provider.id]?.[modelId] || null
      : null;
    this.draft = {
      id: modelId || '',
      contextLength: existing?.contextLength ? String(existing.contextLength) : '',
      maxOutputTokens: existing?.maxOutputTokens ? String(existing.maxOutputTokens) : '',
      reasoning: existing?.reasoning ?? Boolean(app.state.meta?.reasoning),
      vision: existing?.vision ?? Boolean(app.state.meta?.vision),
    };
  }

  get currentKey() {
    return FIELDS[this.field];
  }

  async fetchMetadata() {
    const modelId = this.draft.id.trim();
    if (!modelId) {
      this.error = 'Type a model ID first.';
      return;
    }
    this.loading = true;
    this.error = '';
    this.status = '';
    this.app.render();
    try {
      const meta = await getModelMetadata(
        this.app.state.provider,
        modelId,
        resolveApiKey(this.app.state.provider, this.app.state.config),
        this.app.state.config
      );
      if (meta.contextLength) this.draft.contextLength = String(meta.contextLength);
      if (meta.maxOutputTokens) this.draft.maxOutputTokens = String(meta.maxOutputTokens);
      this.draft.reasoning = Boolean(meta.reasoning);
      this.draft.vision = Boolean(meta.vision);
      this.status = meta.custom
        ? 'Loaded your saved override + catalog metadata.'
        : 'Metadata pulled from models.dev / OpenRouter / provider catalog.';
    } catch (err) {
      this.error = `Metadata fetch failed: ${err.message}`;
    } finally {
      this.loading = false;
      this.app.render();
    }
  }

  async save() {
    const modelId = this.draft.id.trim();
    if (!modelId) {
      this.error = 'Model ID is required.';
      return;
    }
    const spec = {
      contextLength: this.draft.contextLength.trim() ? Number(this.draft.contextLength.trim()) : null,
      maxOutputTokens: this.draft.maxOutputTokens.trim() ? Number(this.draft.maxOutputTokens.trim()) : null,
      reasoning: Boolean(this.draft.reasoning),
      vision: Boolean(this.draft.vision),
    };
    saveCustomModel(this.app.state.config, this.app.state.provider.id, modelId, spec);
    await saveConfig(this.app.state.config);
    await this.app.applyProviderAndModel(this.app.state.provider.id, modelId, null);
    this.app.pushNotice(
      'ok',
      `Custom model saved for ${this.app.state.provider.label}: ${modelId}` +
        (spec.contextLength ? ` · ctx ${spec.contextLength}` : '') +
        (spec.maxOutputTokens ? ` · out ${spec.maxOutputTokens}` : '')
    );
    this.onSaved?.(modelId);
  }

  async deleteCurrent() {
    const modelId = this.draft.id.trim();
    if (!modelId) return;
    if (removeCustomModel(this.app.state.config, this.app.state.provider.id, modelId)) {
      await saveConfig(this.app.state.config);
      this.app.pushNotice('warn', `Removed custom model override: ${modelId}`);
      return 'close';
    }
    this.error = 'This model ID has no saved custom override.';
  }

  async handleKey(ev) {
    if (ev.name === 'escape') return 'close';

    if (ev.ctrl && ev.name === 'f') {
      await this.fetchMetadata();
      return;
    }
    if (ev.ctrl && ev.name === 'd') {
      return this.deleteCurrent();
    }

    if (ev.name === 'up' || (ev.name === 'tab' && ev.shift)) {
      this.field = (this.field - 1 + FIELDS.length) % FIELDS.length;
      return;
    }
    if (ev.name === 'down' || ev.name === 'tab') {
      this.field = (this.field + 1) % FIELDS.length;
      return;
    }

    const key = this.currentKey;
    if (ev.name === 'enter') {
      if (this.field < FIELDS.length - 1) {
        this.field++;
      } else {
        await this.save();
        return 'close';
      }
      return;
    }
    if (key === 'reasoning' || key === 'vision') {
      if (ev.name === 'left' || ev.name === 'right' || (ev.name === 'text' && ev.text === ' ')) {
        this.draft[key] = !this.draft[key];
      }
    } else if (ev.name === 'backspace') {
      this.draft[key] = this.draft[key].slice(0, -1);
    } else if (ev.name === 'text' || ev.name === 'paste') {
      const text = ev.text.replace(/[\r\n]/g, '');
      // Numeric fields only accept digits.
      const clean = key === 'id' ? text : text.replace(/[^0-9]/g, '');
      this.draft[key] += clean;
    }
  }

  render(baseLines, screenW, screenH, tick) {
    const modalW = Math.min(screenW - 4, 82);
    const innerW = modalW - 4;
    const lines = [];
    const p = this.app.state.provider;

    lines.push(
      `${paint(c.accent + c.bold, p.label)} ${paint(c.muted, `· ${p.protocol} · ${p.baseUrl}`)}`
    );
    lines.push(paint(c.muted, 'Register a model ID that /models does not advertise. Ctrl+F pulls catalog metadata.'));
    lines.push('');

    const rows = [
      ['Model ID       ', this.draft.id || paint(c.muted, 'e.g. vendor/model:exacto'), 'id'],
      ['Context tokens ', this.draft.contextLength || paint(c.muted, 'e.g. 128000'), 'contextLength'],
      ['Max output     ', this.draft.maxOutputTokens || paint(c.muted, 'e.g. 16384'), 'maxOutputTokens'],
      ['Reasoning      ', this.draft.reasoning ? paint(c.ok, 'yes') : paint(c.muted, 'no'), 'reasoning'],
      ['Vision         ', this.draft.vision ? paint(c.ok, 'yes') : paint(c.muted, 'no'), 'vision'],
    ];
    rows.forEach(([label, value, key], idx) => {
      const active = idx === this.field;
      const pointer = active ? paint(c.brand + c.bold, '▸ ') : '  ';
      const cursor = active && key === 'id' ? paint(c.brand, '▌') : '';
      const toggleHint =
        active && (key === 'reasoning' || key === 'vision') ? paint(c.muted, '  ←/→ or Space') : '';
      lines.push(
        truncateAnsi(
          `${pointer}${paint(active ? c.accent : c.muted, label)} ${value}${cursor}${toggleHint}`,
          innerW
        )
      );
    });

    lines.push('');
    if (this.loading) {
      const frame = SPINNER_FRAMES[tick % SPINNER_FRAMES.length];
      const col = SPINNER_COLORS[tick % SPINNER_COLORS.length];
      lines.push(`  ${paint(col + c.bold, frame)} ${paint(c.text, 'Fetching model metadata...')}`);
    } else if (this.error) {
      lines.push(paint(c.err, truncateAnsi(this.error, innerW)));
    } else if (this.status) {
      lines.push(paint(c.ok, truncateAnsi(this.status, innerW)));
    }
    lines.push('');
    lines.push(paint(c.muted, 'Tab/↑/↓ field · Enter next/save · Ctrl+F fetch metadata · Ctrl+D remove override · Esc cancel'));

    return compositeCenteredModal(baseLines, screenW, screenH, {
      title: 'Custom Model ID',
      rightTitle: 'provider override',
      lines,
      width: modalW,
    });
  }
}
