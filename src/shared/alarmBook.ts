import type { Alarm } from './widgets'

/**
 * Each space's board alarms (see widgets.ts alarmsOf), kept between looks. A board save changes one space's board,
 * so only that one is read again; reading every board after every save cost a parse of each space's widgets.
 */
export class AlarmBook {
  private bySpace = new Map<number, Alarm[]>()

  /** `read`: the alarms on a space's board as it is now. */
  constructor(private read: (spaceId: number) => Alarm[]) {}

  /**
   * Every alarm on the boards of `spaceIds`. The board of `changed` is read again, as is any space not read before
   * (a new one); spaces no longer listed are forgotten.
   */
  all(spaceIds: readonly number[], changed?: number): Alarm[] {
    if (changed !== undefined) this.bySpace.delete(changed)
    if (this.bySpace.size > 0) {
      const listed = new Set(spaceIds)
      for (const id of this.bySpace.keys()) if (!listed.has(id)) this.bySpace.delete(id)
    }
    const out: Alarm[] = []
    for (const id of spaceIds) {
      let list = this.bySpace.get(id)
      if (!list) {
        list = this.read(id)
        this.bySpace.set(id, list)
      }
      for (const a of list) out.push(a)
    }
    return out
  }
}
