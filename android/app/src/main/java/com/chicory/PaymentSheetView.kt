package com.chicory

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.Outline
import android.view.Gravity
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewOutlineProvider
import android.view.animation.PathInterpolator
import android.widget.FrameLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.max
import kotlin.math.min

/**
 * The payment sheet as it is seen over another app: the app behind dimmed, and a panel at the
 * bottom of the screen that React Native draws in.
 *
 * It is drawn and moved here rather than in JavaScript so that it answers a tapped link at once.
 * With the app closed, JavaScript takes a second or more to load, and until then the panel is
 * already up and can already be sent away.
 */
@SuppressLint("ViewConstructor")
internal class PaymentSheetView(context: Context, private val onDismiss: () -> Unit) : FrameLayout(context) {
  private val density = resources.displayMetrics.density
  private val slop = ViewConfiguration.get(context).scaledTouchSlop
  private val scrim = View(context).apply { setBackgroundColor(Color.BLACK) }
  private val panel = FrameLayout(context).apply {
    setBackgroundColor(context.getColor(R.color.brandBackground))
    clipToOutline = true
    outlineProvider = object : ViewOutlineProvider() {
      // The lower corners are rounded off the bottom of the panel, where nobody sees them.
      override fun getOutline(view: View, outline: Outline) {
        val radius = CORNER_DP * density
        outline.setRoundRect(0, 0, view.width, view.height + radius.toInt(), radius)
      }
    }
  }

  private var moving: ValueAnimator? = null
  private var entered = false
  private var touch = Touch.NONE
  private var from = 0f
  private var speed: VelocityTracker? = null

  /** How far the panel is below where it rests, and with it how much of the dimming is left. */
  private var offset = 0f
    set(value) {
      field = value
      panel.translationY = value
      scrim.alpha = if (panel.height == 0) 0f else DIM * (1 - min(1f, value / panel.height))
    }

  init {
    scrim.alpha = 0f
    addView(scrim, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    addView(panel, LayoutParams(LayoutParams.MATCH_PARENT, 0, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL))
  }

  /** The view React Native draws in, which fills the panel. */
  fun draw(content: View) {
    panel.addView(content, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  /** Slides the panel up, from wherever it is. */
  fun enter() {
    if (panel.height == 0) return // The first layout does it.
    // Laid out again at rest: React Native keeps where its view is on the screen from its last
    // layout, which was on the way up.
    slide(0f, ENTER_MS, PathInterpolator(0.05f, 0.7f, 0.1f, 1f)) { panel.getChildAt(0)?.requestLayout() }
  }

  /** Slides the panel away, then runs `gone`. */
  fun leave(gone: () -> Unit) = slide(panel.height.toFloat(), LEAVE_MS, PathInterpolator(0.3f, 0f, 0.8f, 0.15f), gone)

  private fun slide(to: Float, ms: Long, curve: PathInterpolator, done: () -> Unit) {
    moving?.cancel()
    moving = ValueAnimator.ofFloat(offset, to).apply {
      duration = ms
      interpolator = curve
      addUpdateListener { offset = it.animatedValue as Float }
      addListener(object : AnimatorListenerAdapter() {
        private var cancelled = false
        override fun onAnimationCancel(animation: Animator) { cancelled = true }
        override fun onAnimationEnd(animation: Animator) { if (!cancelled) done() }
      })
      start()
    }
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    val top = ViewCompat.getRootWindowInsets(this)
      ?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())?.top ?: 0
    panel.layoutParams = (panel.layoutParams as LayoutParams).apply {
      width = min(MeasureSpec.getSize(widthMeasureSpec), (WIDEST_DP * density).toInt())
      height = panelHeight(MeasureSpec.getSize(heightMeasureSpec), top, density)
    }
    super.onMeasure(widthMeasureSpec, heightMeasureSpec)
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    super.onLayout(changed, left, top, right, bottom)
    if (entered || panel.height == 0) return
    entered = true
    offset = panel.height.toFloat()
    enter()
  }

  // Above the panel a touch sends the sheet away. On its top edge, a pull down takes the panel
  // with it. Everything else is React Native's.
  override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        from = event.y
        val edge = panel.top + offset
        val beside = event.x < panel.left || event.x > panel.right
        touch = when {
          event.y < edge || beside -> Touch.OUTSIDE
          event.y < edge + GRIP_DP * density -> Touch.GRIP
          else -> Touch.NONE
        }
        return touch == Touch.OUTSIDE
      }
      MotionEvent.ACTION_MOVE -> if (touch == Touch.GRIP && event.y - from > slop) {
        touch = Touch.PULL
        from = event.y - offset
        moving?.cancel()
        speed = VelocityTracker.obtain()
        return true
      }
    }
    return false
  }

  @SuppressLint("ClickableViewAccessibility") // A screen reader has the sheet's own close button.
  override fun onTouchEvent(event: MotionEvent): Boolean {
    val ended = event.actionMasked == MotionEvent.ACTION_UP
    when (touch) {
      Touch.OUTSIDE -> if (ended) onDismiss()
      Touch.PULL -> {
        speed?.addMovement(event)
        if (event.actionMasked == MotionEvent.ACTION_MOVE) offset = max(0f, event.y - from)
        if (ended || event.actionMasked == MotionEvent.ACTION_CANCEL) {
          speed?.computeCurrentVelocity(1000)
          val flung = (speed?.yVelocity ?: 0f) > FLING_DP * density
          speed?.recycle()
          speed = null
          touch = Touch.NONE
          if (ended && (flung || offset > panel.height * LET_GO)) onDismiss() else enter()
        }
      }
      else -> Unit
    }
    return true
  }

  override fun onDetachedFromWindow() {
    moving?.cancel()
    super.onDetachedFromWindow()
  }

  private enum class Touch { NONE, OUTSIDE, GRIP, PULL }

  companion object {
    private const val CORNER_DP = 28f
    private const val WIDEST_DP = 640f
    private const val GRIP_DP = 56f
    private const val FLING_DP = 900f
    private const val LET_GO = 0.25f
    private const val DIM = 0.6f
    private const val ENTER_MS = 320L
    private const val LEAVE_MS = 180L

    /**
     * Tall enough for a whole review without scrolling, and always short of the status bar, so
     * some of the app behind is still seen.
     */
    fun panelHeight(window: Int, top: Int, density: Float): Int {
      val wanted = max(window * 0.74f, 600f * density)
      return min(wanted, window - top - 24f * density).toInt().coerceAtLeast(0)
    }
  }
}
