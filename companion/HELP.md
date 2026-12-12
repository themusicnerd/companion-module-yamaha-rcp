## Yamaha Remote Control Protocol

Please visit https://discourse.checkcheckonetwo.com for help, discussions, suggestions, etc.

This module is not developed by Yamaha and as such Yamaha accepts no liability for the usage of this module. Yamaha also has no responsibility to support this module.

_Andrew Broughton, 2025_

---

**Instructions**

Note that this module only works to connected hardware. It does not work with the Editor.

**MACROS** ("Learn" Function)

> _If you are looking to use the pre-made Macro button, Download a Macro Button page from https://discourse.checkcheckonetwo.com/t/macro-page-for-yamaha-rcp-and-midi-module_

> Macros utilize the Action Recorder feature, and will only work while connected to a console.

> Using one of the buttons you imported from the link above, press and hold the **REC Macro** button for 3 seconds to reset it. It will turn green and show **Ready to Record**. Press and hold it again to start recording. When it shows **REC Step: 0**, start doing stuff on the console. The Steps will increase as you add operations. Press it again to stop recording. All the actions you performed are now stored to that button. The button's name will change to **New Macro**. To reset the button and start again, simply press and hold the button for 3 seconds again until it turns green.

> Don't forget that you can create a macro by pressing a SD button (while recording) that already has actions on it while a console is connected.The new Macro will have those commands in it as well as any you added before you pressed the button or after!

**VARIABLES**

> "Auto-Create Variable" has been depricated. Use Companion local variables with value feedbacks in their place.

**CUSTOM FADER BANKS** (CL/QL)

> The **Custom Fader** actions and feedbacks follow whatever is assigned to a custom fader on the console, so buttons stay in sync when the bank changes. Choose the section, bank and fader position; the module works out which channel (input, stereo input, mix, matrix, DCA or stereo master) is there.

> The **Custom Fader Bank** presets come in pairs for each fader, both coloured like the channel and greyed out when it is off: **Custom Fader On** shows the channel name and ON/OFF and toggles it when pressed, and **Custom Fader Level** shows the name and level and adjusts the level with an encoder.

**FADES**

> Fader and send level actions (and **Custom Fader: Level**) have a **Fade time** option. Leave it at 0 to jump straight to the level, or enter a number of seconds (variables work too) to move there smoothly. A new value for the same level, faded or not, takes over from a fade that's already running.

> Fades are sent through the normal command queue on one shared timer. **Fade step interval** sets how often levels are updated (40 ms is the default, and was tested on CL5). **Fade updates per step** caps how many levels are sent each step; when more fades than that are running they take turns, so the traffic stays the same and every fade still lands on time, give or take a step or two when many finish together.

> With **Stop fades on scene recall?** on (the default), recalling a scene from Companion or the console stops all running fades, so they don't fight with the recall. With **Stop a fade when its fader is moved elsewhere?** on (the default), a fade stops if the console reports someone else changed that level.

> The **Fader Fades** presets fade a channel up to 0 dB on the first press and out on the second. Set the channel and fade time on the button's local variables.
