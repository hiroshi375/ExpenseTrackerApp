package expo.modules.signinautofill

import android.os.Build
import android.view.autofill.AutofillManager
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SignInAutofillModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SignInAutofill")

    AsyncFunction("commit") {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val manager = appContext.currentActivity?.getSystemService(AutofillManager::class.java)
        if (manager?.isEnabled == true) manager.commit()
      }
    }.runOnQueue(Queues.MAIN)
  }
}
