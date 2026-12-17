// TriggerService: keeps at most one time-driven trigger for runWorker.
// (ARCHITECTURE.md §4, §11)

var WORKER_TRIGGER_HANDLER_ = 'runWorker';

function findWorkerTrigger_() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === WORKER_TRIGGER_HANDLER_) return triggers[i];
  }
  return null;
}

var TriggerService = {
  isInstalled: function () {
    return findWorkerTrigger_() !== null;
  },

  // Removes any existing runWorker trigger(s) first, so there is never more
  // than one installed at a time.
  install: function (pollIntervalMinutes) {
    TriggerService.uninstall();
    var builder = ScriptApp.newTrigger(WORKER_TRIGGER_HANDLER_).timeBased();
    if (pollIntervalMinutes === 60) {
      builder.everyHours(1);
    } else {
      // GAS only supports 1/5/10/15/30 for everyMinutes().
      builder.everyMinutes(pollIntervalMinutes);
    }
    builder.create();
  },

  uninstall: function () {
    var triggers = ScriptApp.getProjectTriggers();
    triggers.forEach(function (t) {
      if (t.getHandlerFunction() === WORKER_TRIGGER_HANDLER_) {
        ScriptApp.deleteTrigger(t);
      }
    });
  }
};
