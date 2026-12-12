// Fader fades: moves a level parameter to a target over time by sending stepped "set" commands.
//
// Everything runs off one shared timer so console traffic stays bounded however many fades are running:
// - each tick sends at most `maxConcurrentFades` level updates; extra fades share the ticks round-robin
// - each fade's position is worked out from the clock, so a fade that gets fewer updates still lands on time
// - steps go through the normal command queue, which replaces any queued value for the same fader
// - a tick is skipped while the command queue is backed up, so fades never crowd out other traffic
// - the final value is always sent
// A fade stops when the same parameter gets a new value from Companion, when a scene is recalled (from Companion or
// the console, optional), or when the console reports someone else moved that fader (optional).

import paramFuncs from './paramFuncs.js'
import type { RcpCommand, RcpOptions, YamahaInputField, YamahaInstance } from './types.js'

export const FADE_DEFAULTS = {
	stepInterval: 40, // ms. Tested on CL5 (MAIN V5.90): faster than this can stall the connection for a few seconds
	maxConcurrent: 6, // level updates per step
}
const FADER_FLOOR = -9000 // -90.00 dB: fades to or from -Inf are worked out from here
const BACKLOG_LIMIT = 20 // queued commands before fade steps are held back
const START_VALUE_WAIT = 1000 // ms to wait for the console to report a fader's level before giving up on a fade

/** Whether a parameter is a dB level that can be faded (fader levels, send levels and the like). */
export function isFadeable(rcpCmd: RcpCommand | undefined): boolean {
	return (
		rcpCmd !== undefined &&
		rcpCmd.Type == 'integer' &&
		rcpCmd.Unit == 'dB' &&
		Number(rcpCmd.Min) <= -32768 &&
		Number(rcpCmd.Scale) == 100 &&
		rcpCmd.Address.endsWith('/Level')
	)
}

/** Scene recall, recall next/previous. Not scene store (1001). */
export function isSceneRecall(rcpCmd: RcpCommand | undefined): boolean {
	return rcpCmd !== undefined && rcpCmd.Index >= 1000 && rcpCmd.Index < 2000 && rcpCmd.Index != 1001
}

/** Fade time option, in seconds, for level actions. */
export function fadeOption(): YamahaInputField {
	return {
		type: 'textinput',
		id: 'Fade',
		label: 'Fade time (seconds, 0 = none)',
		default: '0',
		useVariables: true,
		tooltip: 'Moves the level over this many seconds instead of jumping straight to it.',
	}
}

/** Fade time in ms from an action's options; 0 for none or anything that isn't a positive number. */
export function fadeTimeMs(fade: unknown): number {
	const seconds = Number(String(fade ?? '').trim() || 0)
	return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) * 1000 : 0
}

/** Level (in console units, dB x 100) part way through a fade. Linear in dB, with -Inf treated as -90 dB. */
export function levelAt(start: number, end: number, elapsed: number, duration: number, min: number): number {
	if (elapsed >= duration) return end
	const from = Math.max(start, FADER_FLOOR)
	const to = Math.max(end, FADER_FLOOR)
	const level = Math.round(from + (to - from) * (elapsed / duration))
	return level <= FADER_FLOOR && to <= FADER_FLOOR ? min : level
}

interface Fade {
	key: string
	cmd: RcpOptions // Address, X, Y
	rcpCmd: RcpCommand
	target: string | number // as given in the action, resolved once the start value is known
	rel: boolean
	duration: number
	start?: number
	end?: number
	startedAt?: number
	requestedAt: number
	lastSent?: number
	recentSent: number[] // last few values sent, so our own values coming back are never mistaken for a console move
	lastUpdate: number // tick count of the last update sent, for round-robin
}

const keyOf = (cmd: { Address: string; X: number | string; Y: number | string }) =>
	`${cmd.Address}:${Number(cmd.X) || 0}:${Number(cmd.Y) || 0}`

const configNumber = (value: unknown, fallback: number, min: number, max: number) => {
	const n = parseInt(String(value))
	return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback
}

export class FadeEngine {
	private fades = new Map<string, Fade>()
	private timer: ReturnType<typeof setInterval> | undefined
	private ticks = 0

	constructor(private instance: YamahaInstance) {}

	get active(): number {
		return this.fades.size
	}

	private get stepInterval() {
		return configNumber(globalThis.config.fadeStepInterval, FADE_DEFAULTS.stepInterval, 20, 500)
	}

	private get maxPerStep() {
		return configNumber(globalThis.config.maxConcurrentFades, FADE_DEFAULTS.maxConcurrent, 1, 32)
	}

	/** Start (or restart) a fade on one parameter. `cmd` is a parsed "set" command with Val, Rel and 0-based X/Y. */
	start(cmd: RcpOptions, rcpCmd: RcpCommand, duration: number): void {
		const key = keyOf(cmd)
		this.fades.set(key, {
			key,
			cmd: { Address: cmd.Address, X: cmd.X, Y: cmd.Y, Val: '' },
			rcpCmd,
			target: cmd.Val,
			rel: !!cmd.Rel,
			duration,
			requestedAt: Date.now(),
			lastUpdate: -1,
			recentSent: [],
		})
		this.prepare(this.fades.get(key))
		if (this.timer === undefined) {
			this.timer = setInterval(() => this.tick(), this.stepInterval)
		}
	}

	/** Stop the fade on this parameter, if there is one. The fader stays where the fade left it. */
	cancel(cmd: { Address: string; X: number | string; Y: number | string }): void {
		if (this.fades.delete(keyOf(cmd))) this.stopTimerIfIdle()
	}

	cancelAll(reason?: string): void {
		if (this.fades.size > 0 && reason) {
			this.instance.log('debug', `Stopping ${this.fades.size} fade(s): ${reason}`)
		}
		this.fades.clear()
		this.stopTimerIfIdle()
	}

	/** A NOTIFY from the console: if it's for a fader being faded and isn't what we sent, someone else moved it. */
	consoleChanged(address: string, X: number | string, Y: number | string, val: number | string): void {
		if (globalThis.config.cancelFadeOnConsoleChange === false) return
		const fade = this.fades.get(keyOf({ Address: address, X, Y }))
		if (fade === undefined || fade.startedAt === undefined) return
		if (fade.recentSent.includes(Number(val))) return
		this.instance.log('debug', `Fade on ${fade.key} stopped: level changed on the console`)
		this.cancel(fade.cmd)
	}

	// Work out start and end once the current level is known
	private prepare(fade: Fade): boolean {
		if (fade.startedAt !== undefined) return true
		const current = this.instance.getFromDataStore(fade.cmd) // requests it from the console if it isn't known
		if (current === undefined) return false

		const start = parseInt(String(current))
		// parseVal handles dB / -Inf / relative values the same way as an instant change
		const end = parseInt(
			String(paramFuncs.parseVal(this.instance, { ...fade.cmd, Val: String(fade.target), Rel: fade.rel })),
		)
		if (!Number.isFinite(start) || !Number.isFinite(end)) {
			this.instance.log('warn', `Can't fade ${fade.key}: level isn't a number`)
			this.fades.delete(fade.key)
			return false
		}
		fade.start = start
		fade.end = Math.min(Math.max(end, Number(fade.rcpCmd.Min)), Number(fade.rcpCmd.Max))
		fade.startedAt = Date.now()
		if (start == fade.end) fade.duration = 0
		return true
	}

	private tick(): void {
		this.ticks++
		if (this.fades.size == 0) return this.stopTimerIfIdle()
		if (!this.instance.socket?.isConnected) return this.cancelAll('disconnected')

		const now = Date.now()
		const ready: Fade[] = []
		for (const fade of [...this.fades.values()]) {
			if (this.prepare(fade)) {
				ready.push(fade)
			} else if (this.fades.has(fade.key) && now - fade.requestedAt > START_VALUE_WAIT) {
				this.instance.log('warn', `Can't fade ${fade.key}: the console hasn't reported its current level`)
				this.fades.delete(fade.key)
			}
		}

		// Finished fades go first so they always get their final value, still within the per-step limit. While the queue
		// is backed up only final values are sent
		const finished = ready.filter((f) => now - f.startedAt >= f.duration)
		const backedUp = this.instance.cmdQueue.length > BACKLOG_LIMIT
		const running = backedUp ? [] : ready.filter((f) => now - f.startedAt < f.duration)

		// Least recently updated first, so every fade gets its turn when there are more fades than updates per step
		finished.sort((a, b) => a.lastUpdate - b.lastUpdate)
		running.sort((a, b) => a.lastUpdate - b.lastUpdate)

		for (const fade of [...finished, ...running].slice(0, this.maxPerStep)) {
			const level = levelAt(fade.start, fade.end, now - fade.startedAt, fade.duration, Number(fade.rcpCmd.Min))
			const done = level == fade.end && now - fade.startedAt >= fade.duration
			if (level !== fade.lastSent || done) {
				fade.lastSent = level
				fade.recentSent = [...fade.recentSent.slice(-7), level]
				fade.lastUpdate = this.ticks
				this.instance.addToCmdQueue({ ...fade.cmd, Val: toDb(level, fade.rcpCmd), Rel: false, prefix: 'set' })
			}
			if (done) this.fades.delete(fade.key)
		}
		this.stopTimerIfIdle()
	}

	private stopTimerIfIdle() {
		if (this.fades.size == 0 && this.timer !== undefined) {
			clearInterval(this.timer)
			this.timer = undefined
		}
	}

	destroy(): void {
		this.fades.clear()
		this.stopTimerIfIdle()
	}
}

// The command queue takes values the way actions give them (dB or -Inf)
const toDb = (level: number, rcpCmd: RcpCommand) =>
	level <= Number(rcpCmd.Min) ? '-Inf' : level / Number(rcpCmd.Scale)

/**
 * Send a "set" from an action: fades it when there's a fade time and the parameter is a level, otherwise sends it
 * straight away. Either way, any fade already running on that parameter is replaced.
 */
export function setValue(instance: YamahaInstance, cmd: RcpOptions, rcpCmd: RcpCommand, fade?: unknown): void {
	if (isSceneRecall(rcpCmd) && globalThis.config.cancelFadesOnSceneRecall !== false) {
		instance.fades.cancelAll('scene recall from Companion')
	}
	const duration = isFadeable(rcpCmd) ? fadeTimeMs(fade) : 0
	if (duration > 0) {
		instance.fades.start(cmd, rcpCmd, duration)
	} else {
		instance.fades.cancel(cmd)
		instance.addToCmdQueue(cmd)
	}
}
