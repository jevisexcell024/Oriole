/** Request fullscreen while the Start click still grants browser permission. */
export async function startExam<T>(options: {
  fullscreen: boolean;
  checkIn: () => Promise<void>;
  createAttempt: () => Promise<T>;
}): Promise<T> {
  let enteredFullscreen = false;
  if (options.fullscreen && !document.fullscreenElement) {
    try {
      await document.documentElement.requestFullscreen();
      enteredFullscreen = !!document.fullscreenElement;
    } catch {
      // The session page can ask the student to enter fullscreen again.
    }
  }

  try {
    await options.checkIn();
    return await options.createAttempt();
  } catch (error) {
    if (enteredFullscreen && document.fullscreenElement === document.documentElement) {
      await document.exitFullscreen().catch(() => {});
    }
    throw error;
  }
}
