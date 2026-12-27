import {
  AppMode,
  LiveControlState,
  PptHyperlinkAction,
  ProgramItem,
  buildPptStepBatches,
  findSplitPptCueIndex,
  getActivePptSlideLayers,
  getPptSlideCount,
} from '../types/program';

export function getCurrentPptCoords(
  item: ProgramItem | null | undefined,
  liveState: LiveControlState
): { slideIndex: number; stepIndex: number; totalSlides: number; totalSteps: number; isDeck: boolean } {
  if (!item || item.type !== 'ppt') {
    return { slideIndex: 0, stepIndex: 0, totalSlides: 0, totalSteps: 0, isDeck: false };
  }
  const isDeck = Boolean(item.pptDeck && item.pptDeck.slides.length > 0);
  const totalSlides = isDeck ? getPptSlideCount(item) : item.pptMeta?.totalSlides || 1;
  const matching = liveState.pptState?.cueId === item.id;
  const slideIndex = isDeck
    ? Math.max(0, Math.min(Math.max(0, totalSlides - 1), matching ? liveState.pptState!.slideIndex : 0))
    : Math.max(0, (item.pptMeta?.originalSlideNumber || 1) - 1);
  const activeLayers = isDeck ? getActivePptSlideLayers(item, slideIndex) : item.layers || [];
  const totalSteps = buildPptStepBatches(activeLayers).length;
  const stepIndex = matching
    ? Math.max(0, Math.min(totalSteps, liveState.pptState!.stepIndex))
    : 0;
  return { slideIndex, stepIndex, totalSlides, totalSteps, isDeck };
}

export function buildPptStepPatch(params: {
  items: ProgramItem[];
  cueIndex: number;
  liveState: LiveControlState;
  direction: 'next' | 'prev';
  updatedBy: AppMode;
}): Partial<LiveControlState> | null {
  const { items, cueIndex, liveState, direction, updatedBy } = params;
  const item = items[cueIndex];
  if (!item || item.type !== 'ppt') return null;

  const coords = getCurrentPptCoords(item, liveState);
  const nextJumpSeq = (liveState.pptState?.jumpSeq || 0) + 1;
  const prevHistory =
    liveState.pptState?.cueId === item.id ? liveState.pptState.history || [] : [];

  if (direction === 'next') {
    if (coords.stepIndex < coords.totalSteps) {
      return {
        pptState: {
          cueId: item.id,
          slideIndex: coords.slideIndex,
          stepIndex: coords.stepIndex + 1,
          jumpSeq: nextJumpSeq,
          history: prevHistory,
          updatedBy,
        },
      };
    }
    if (coords.isDeck && coords.slideIndex < coords.totalSlides - 1) {
      return {
        pptState: {
          cueId: item.id,
          slideIndex: coords.slideIndex + 1,
          stepIndex: 0,
          jumpSeq: nextJumpSeq,
          history: [...prevHistory.slice(-19), coords.slideIndex],
          updatedBy,
        },
      };
    }
    // Split cue or end of deck: move to next cue if available
    if (cueIndex < items.length - 1) {
      const nextCue = items[cueIndex + 1];
      return {
        cueIndex: cueIndex + 1,
        cueId: nextCue.id,
        status: 'playing',
        blackout: false,
        fallbackActive: false,
        pptState: {
          cueId: nextCue.id,
          slideIndex: 0,
          stepIndex: 0,
          jumpSeq: nextJumpSeq,
          history: [],
          updatedBy,
        },
      };
    }
    return null;
  }

  // direction === 'prev'
  if (coords.stepIndex > 0) {
    return {
      pptState: {
        cueId: item.id,
        slideIndex: coords.slideIndex,
        stepIndex: coords.stepIndex - 1,
        jumpSeq: nextJumpSeq,
        history: prevHistory,
        updatedBy,
      },
    };
  }
  if (coords.isDeck && coords.slideIndex > 0) {
    const prevSlideIdx = coords.slideIndex - 1;
    const prevLayers = getActivePptSlideLayers(item, prevSlideIdx);
    const prevTotalSteps = buildPptStepBatches(prevLayers).length;
    return {
      pptState: {
        cueId: item.id,
        slideIndex: prevSlideIdx,
        stepIndex: prevTotalSteps,
        jumpSeq: nextJumpSeq,
        history: prevHistory,
        updatedBy,
      },
    };
  }
  if (cueIndex > 0) {
    const prevCue = items[cueIndex - 1];
    return {
      cueIndex: cueIndex - 1,
      cueId: prevCue.id,
      status: 'playing',
      blackout: false,
      fallbackActive: false,
      pptState: {
        cueId: prevCue.id,
        slideIndex: 0,
        stepIndex: 0,
        jumpSeq: nextJumpSeq,
        history: [],
        updatedBy,
      },
    };
  }
  return null;
}

export function buildPptHyperlinkPatch(params: {
  items: ProgramItem[];
  cueIndex: number;
  liveState: LiveControlState;
  action: PptHyperlinkAction;
  updatedBy: AppMode;
}): { patch: Partial<LiveControlState> | null; externalUrl?: string } {
  const { items, cueIndex, liveState, action, updatedBy } = params;
  if (!action || action.kind === 'none') return { patch: null };
  if (action.kind === 'url') {
    return { patch: null, externalUrl: action.url };
  }
  if (action.kind === 'end_show') {
    return { patch: { status: 'standby', blackout: false } };
  }

  const item = items[cueIndex];
  if (!item || item.type !== 'ppt') return { patch: null };
  const coords = getCurrentPptCoords(item, liveState);
  const nextJumpSeq = (liveState.pptState?.jumpSeq || 0) + 1;
  const prevHistory =
    liveState.pptState?.cueId === item.id ? liveState.pptState.history || [] : [];

  if (coords.isDeck) {
    let targetSlide = coords.slideIndex;
    if (action.kind === 'slide' && action.targetSlideNumber) {
      targetSlide = Math.max(0, Math.min(coords.totalSlides - 1, action.targetSlideNumber - 1));
    } else if (action.kind === 'next') {
      targetSlide = Math.min(coords.totalSlides - 1, coords.slideIndex + 1);
    } else if (action.kind === 'prev') {
      targetSlide = Math.max(0, coords.slideIndex - 1);
    } else if (action.kind === 'first') {
      targetSlide = 0;
    } else if (action.kind === 'last') {
      targetSlide = Math.max(0, coords.totalSlides - 1);
    } else if (action.kind === 'last_viewed') {
      targetSlide = prevHistory.length > 0 ? prevHistory[prevHistory.length - 1] : coords.slideIndex;
    }
    return {
      patch: {
        pptState: {
          cueId: item.id,
          slideIndex: targetSlide,
          stepIndex: 0,
          jumpSeq: nextJumpSeq,
          history:
            action.kind === 'last_viewed'
              ? prevHistory.slice(0, -1)
              : [...prevHistory.slice(-19), coords.slideIndex],
          updatedBy,
        },
      },
    };
  }

  // Split independent PPT cue: resolve target cue inside same deckGroupId
  const deckGroupId = item.pptMeta?.deckGroupId || '';
  let targetCueIdx = -1;
  if (action.kind === 'slide' && action.targetSlideNumber && deckGroupId) {
    targetCueIdx = findSplitPptCueIndex(items, deckGroupId, action.targetSlideNumber);
  } else if (action.kind === 'next' && cueIndex < items.length - 1) {
    targetCueIdx = cueIndex + 1;
  } else if (action.kind === 'prev' && cueIndex > 0) {
    targetCueIdx = cueIndex - 1;
  } else if (action.kind === 'first' && deckGroupId) {
    targetCueIdx = items.findIndex((it) => it.type === 'ppt' && it.pptMeta?.deckGroupId === deckGroupId);
  } else if (action.kind === 'last' && deckGroupId) {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].type === 'ppt' && items[i].pptMeta?.deckGroupId === deckGroupId) {
        targetCueIdx = i;
        break;
      }
    }
  } else if (action.kind === 'last_viewed' && prevHistory.length > 0) {
    const lastSlideNum = prevHistory[prevHistory.length - 1];
    targetCueIdx = deckGroupId ? findSplitPptCueIndex(items, deckGroupId, lastSlideNum) : -1;
  }

  if (targetCueIdx >= 0 && items[targetCueIdx]) {
    const targetCue = items[targetCueIdx];
    return {
      patch: {
        cueIndex: targetCueIdx,
        cueId: targetCue.id,
        status: 'playing',
        blackout: false,
        fallbackActive: false,
        pptState: {
          cueId: targetCue.id,
          slideIndex: 0,
          stepIndex: 0,
          jumpSeq: nextJumpSeq,
          history:
            action.kind === 'last_viewed'
              ? prevHistory.slice(0, -1)
              : [...prevHistory.slice(-19), item.pptMeta?.originalSlideNumber || 1],
          updatedBy,
        },
      },
    };
  }
  return { patch: null };
}
