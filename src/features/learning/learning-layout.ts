export const defaultLearningSidePercent = 37

export function clampLearningSidePercent(containerWidth: number, requestedPercent: number): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0 || !Number.isFinite(requestedPercent)) return defaultLearningSidePercent
  const minimumSide = Math.min(370, containerWidth * 0.45)
  const minimumBrowser = Math.min(420, containerWidth * 0.5)
  const maximumSide = Math.max(minimumSide, Math.min(containerWidth * 0.7, containerWidth - minimumBrowser))
  const requestedWidth = containerWidth * requestedPercent / 100
  return Math.min(maximumSide, Math.max(minimumSide, requestedWidth)) / containerWidth * 100
}

export function learningSidePercentFromPointer(containerLeft: number, containerWidth: number, clientX: number): number {
  const requestedPercent = (containerLeft + containerWidth - clientX) / containerWidth * 100
  return clampLearningSidePercent(containerWidth, requestedPercent)
}
