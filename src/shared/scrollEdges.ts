/** Which edges of a scroller have content past them, for the fades drawn there. Half a pixel of slack covers zoom rounding. */
export function scrollEdges(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number
): { top: boolean; bottom: boolean } {
  return {
    top: scrollTop > 0.5,
    bottom: scrollTop + clientHeight < scrollHeight - 0.5
  }
}
