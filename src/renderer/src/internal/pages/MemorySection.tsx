import { useEffect, useState } from 'react'
import {
  IDLE_CHOICES_MIN,
  MAX_LOADED_CHOICES,
  MEMORY_LIMIT_CHOICES_MB,
  MEMORY_PRESETS,
  normalizeSites,
  PRELOAD_CHOICES,
  presetOf,
  type MemoryPreset
} from '@shared/memory'
import { resolveMode, type PerformanceMode } from '@shared/performance'
import type { MemoryStats, Settings } from '@shared/types'
import { Group, Row, Segmented, Select, Toggle } from '@renderer/internal/ui'

const PRESET_LABEL: Record<MemoryPreset | 'custom', string> = {
  relaxed: 'Relaxed',
  balanced: 'Balanced',
  aggressive: 'Maximum',
  custom: 'Custom'
}

const idleLabel = (m: number): string =>
  m < 60 ? `${m} minute${m === 1 ? '' : 's'}` : `${m / 60} hour${m === 60 ? '' : 's'}`

interface Props {
  s: Settings
  update: (patch: Partial<Settings>) => Promise<void>
}

/** Memory saver: unloads background tabs, with a preset on top of the individual controls. */
export function MemorySection({ s, update }: Props): React.JSX.Element {
  const [stats, setStats] = useState<MemoryStats | null>(null)
  const [freed, setFreed] = useState<number | null>(null)
  // Text being typed; null while showing the saved list.
  const [draft, setDraft] = useState<string | null>(null)
  const sites = draft ?? s.neverUnloadSites.join('\n')

  const refresh = (): void => void window.panesInternal.memoryStats().then(setStats)
  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 4000)
    return () => clearInterval(t)
  }, [])

  const preset = presetOf(s)
  // Chromium's process switches are read once at launch, so a change waits for a restart.
  const needsRestart =
    !!stats && resolveMode(s.performanceMode, stats.totalGb * 1024 ** 3) !== stats.runningMode
  const free = async (): Promise<void> => {
    setFreed(await window.panesInternal.memoryFree())
    refresh()
    setTimeout(() => setFreed(null), 3000)
  }
  const saveSites = (): void => {
    const list = normalizeSites(sites.split(/[\n,]+/))
    setDraft(null)
    void update({ neverUnloadSites: list })
  }

  return (
    <Group
      title="Memory"
      footer="Unloaded tabs keep their title, icon and a snapshot, and reload when you open them. Tabs that are playing sound, loading, in picture in picture, or on screen are never unloaded."
    >
      <Row
        label="Performance"
        hint="Tabs on the same site share one process in both modes. Efficient also runs Chromium in its low-memory mode. Auto chooses Efficient on computers with 8 GB of memory or less."
      >
        <Segmented
          label="Performance"
          value={s.performanceMode}
          options={(
            [
              ['auto', 'Auto'],
              ['balanced', 'Balanced'],
              ['efficient', 'Efficient']
            ] as Array<[PerformanceMode, string]>
          ).map(([value, label]) => ({ value, label }))}
          onChange={(v) => void update({ performanceMode: v })}
        />
      </Row>
      {needsRestart && (
        <Row label="Restart to apply" hint="Your tabs come back as they were.">
          <button
            className="int-btn primary small"
            onClick={() => void window.panesInternal.restart()}
          >
            Restart Panes
          </button>
        </Row>
      )}
      <Row
        label="Ready after a restart"
        hint="Your most recently used tabs load in the background shortly after Panes opens, so they open at once. Resting tabs use little memory."
      >
        <Select
          label="Ready after a restart"
          value={s.preloadTabs}
          options={PRELOAD_CHOICES.map((n) => ({
            value: n as number,
            label: n === 0 ? 'Off' : `${n} tabs`
          }))}
          onChange={(v) => void update({ preloadTabs: v })}
        />
      </Row>
      <Row
        label="Sharper card pictures"
        hint="Pages' pictures on the board are taken and kept at a higher resolution, so cards stay sharp when you zoom in. Turn off to use less memory and graphics memory."
      >
        <Toggle
          label="Sharper card pictures"
          on={s.sharpCardPictures}
          onChange={(v) => void update({ sharpCardPictures: v })}
        />
      </Row>
      <Row
        label="Live video on cards"
        hint="Videos playing in a tab play live on its card on the board. Turn off to save memory and graphics work: cards show a still picture and keep their play controls."
      >
        <Toggle
          label="Live video on cards"
          on={s.liveCards}
          onChange={(v) => void update({ liveCards: v })}
        />
      </Row>
      <Row
        label="Memory saver"
        hint="Unload background tabs you are not using. Helps most on computers with little memory."
      >
        <Toggle
          label="Memory saver"
          on={s.memorySaver}
          onChange={(v) => void update({ memorySaver: v })}
        />
      </Row>
      {s.memorySaver && (
        <>
          <Row
            label="Level"
            hint="Presets for the two settings below. Change either and it becomes Custom."
          >
            <Segmented
              label="Memory saver level"
              value={preset === 'custom' ? 'balanced' : preset}
              options={(Object.keys(MEMORY_PRESETS) as MemoryPreset[]).map((p) => ({
                value: p,
                label: PRESET_LABEL[p]
              }))}
              onChange={(p) => void update({ ...MEMORY_PRESETS[p] })}
            />
          </Row>
          <Row
            label="Unload a tab after"
            hint="How long a background tab can go unused first. While the computer has plenty of free memory, idle tabs stay paused instead, so they open at once."
          >
            <Select
              label="Unload a tab after"
              value={s.unloadIdleMin}
              options={IDLE_CHOICES_MIN.map((m) => ({ value: m as number, label: idleLabel(m) }))}
              onChange={(v) => void update({ unloadIdleMin: v })}
            />
          </Row>
          <Row
            label="Most tabs kept loaded"
            hint="Past this number the least recently used tabs unload at once, whatever their age."
          >
            <Select
              label="Most tabs kept loaded"
              value={s.maxLoadedTabs}
              options={MAX_LOADED_CHOICES.map((n) => ({
                value: n as number,
                label: n === 0 ? 'No limit' : `${n} tabs`
              }))}
              onChange={(v) => void update({ maxLoadedTabs: v })}
            />
          </Row>
          <Row
            label="Limit Panes' memory"
            hint="Past this, Panes frees memory by itself: the local AI first, then the tabs you used least, heaviest first. Pages on screen and playing are kept."
          >
            <Select
              label="Limit Panes' memory"
              value={s.memoryLimitMb}
              options={MEMORY_LIMIT_CHOICES_MB.map((mb) => ({
                value: mb as number,
                label: mb === 0 ? 'No limit' : `${mb / 1024} GB`
              }))}
              onChange={(v) => void update({ memoryLimitMb: v })}
            />
          </Row>
          <Row
            label="Rest other spaces quickly"
            hint="Tabs in spaces you are not using stop running after 2 minutes. They still come back instantly."
          >
            <Toggle
              label="Rest other spaces quickly"
              on={s.unloadOtherSpaces}
              onChange={(v) => void update({ unloadOtherSpaces: v })}
            />
          </Row>
          <Row
            label="Never unload these sites"
            hint="One per line, such as meet.google.com. Subdomains match too."
            stacked
          >
            <textarea
              className="int-text"
              rows={3}
              spellCheck={false}
              value={sites}
              aria-label="Never unload these sites"
              placeholder="figma.com"
              onChange={(e) => setDraft(e.target.value)}
              onBlur={saveSites}
            />
          </Row>
        </>
      )}
      <Row
        label={stats ? `Panes is using ${stats.usedMb} MB` : 'Panes is using ...'}
        hint={stats ? `${stats.loaded} tabs loaded, ${stats.unloaded} unloaded.` : undefined}
      >
        <button className="int-btn small" onClick={() => void free()}>
          {freed === null ? 'Free memory now' : `Unloaded ${freed}`}
        </button>
      </Row>
      <Row
        label="Draw pages inside the window (experimental)"
        hint="Pages are drawn straight into Panes on the graphics card instead of in separate native views, so the board can move and scale them live. Uses more power on pages that keep moving, and about three times as much while a video plays. Applies to pages as they load. With a screen reader running, pages stay in native views so it can read them."
      >
        <Toggle
          label="Draw pages inside the window"
          on={s.offscreenPages}
          onChange={(v) => void update({ offscreenPages: v })}
        />
      </Row>
    </Group>
  )
}
