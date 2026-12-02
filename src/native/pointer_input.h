#ifndef NETFLIX_TV_POINTER_INPUT_H
#define NETFLIX_TV_POINTER_INPUT_H
#include <math.h>
#include <stdio.h>

typedef struct { int touch_active; SDL_FingerID finger; float x,y; Uint32 buttons; } NtvPointerInput;
static double ntv_pointer_unit(double value) { return !isfinite(value)?0.0:value<0?0.0:value>1?1.0:value; }
static int ntv_pointer_buttons(Uint32 value) { return (value&SDL_BUTTON_LMASK?1:0)|(value&SDL_BUTTON_RMASK?2:0)|(value&SDL_BUTTON_MMASK?4:0); }
/* Return 1 for a real mouse, 2 for touch, and 0 for an ignored event. */
static int ntv_pointer_event(NtvPointerInput *state,const SDL_Event *event,int width,int height,int mouse_x,int mouse_y,int shift,FILE *out) {
    if (!state || !event || !out || width<=0 || height<=0) return 0;
    if (event->type==SDL_FINGERDOWN || event->type==SDL_FINGERMOTION || event->type==SDL_FINGERUP) {
        if(event->tfinger.touchId==SDL_MOUSE_TOUCHID) return 0;
        if (!isfinite(event->tfinger.x) || !isfinite(event->tfinger.y)) return 0;
        if (event->type==SDL_FINGERDOWN) { if(state->touch_active) return 0; state->touch_active=1; state->finger=event->tfinger.fingerId; }
        else if (!state->touch_active || state->finger!=event->tfinger.fingerId) return 0;
        state->x=ntv_pointer_unit(event->tfinger.x); state->y=ntv_pointer_unit(event->tfinger.y);
        fprintf(out,"TOUCH %s %.6f %.6f\n",event->type==SDL_FINGERDOWN?"start":event->type==SDL_FINGERUP?"end":"move",(double)state->x,(double)state->y);
        if(event->type==SDL_FINGERUP) state->touch_active=0;
        fflush(out); return 2;
    }
    if(event->type==SDL_WINDOWEVENT && event->window.event==SDL_WINDOWEVENT_FOCUS_LOST) {
        int touch=state->touch_active;
        if(touch)fprintf(out,"TOUCH cancel %.6f %.6f\n",(double)state->x,(double)state->y);
        state->touch_active=0;state->buttons=0;fprintf(out,"MOUSE cancel 0 0 0 0\n");fflush(out);return touch?2:1;
    }
    if(event->type==SDL_MOUSEMOTION || event->type==SDL_MOUSEBUTTONDOWN || event->type==SDL_MOUSEBUTTONUP) {
        Uint32 which=event->type==SDL_MOUSEMOTION?event->motion.which:event->button.which;
        if(which==SDL_TOUCH_MOUSEID) return 0;
        int x,y,button=0; const char *kind;
        if(event->type==SDL_MOUSEMOTION) { x=event->motion.x;y=event->motion.y;state->buttons=event->motion.state;kind="move"; }
        else {
            if(event->button.button!=SDL_BUTTON_LEFT && event->button.button!=SDL_BUTTON_MIDDLE && event->button.button!=SDL_BUTTON_RIGHT) return 0;
            x=event->button.x;y=event->button.y; button=event->button.button==SDL_BUTTON_LEFT?0:event->button.button==SDL_BUTTON_MIDDLE?1:2;
            Uint32 bit=SDL_BUTTON(event->button.button); if(event->type==SDL_MOUSEBUTTONDOWN) state->buttons|=bit; else state->buttons&=~bit;
            kind=event->type==SDL_MOUSEBUTTONDOWN?"press":"release";
        }
        fprintf(out,"MOUSE %s %.6f %.6f %d %d\n",kind,ntv_pointer_unit((double)x/width),ntv_pointer_unit((double)y/height),button,ntv_pointer_buttons(state->buttons));fflush(out);return 1;
    }
    if(event->type==SDL_MOUSEWHEEL && event->wheel.which!=SDL_TOUCH_MOUSEID) {
        double dx=event->wheel.x,dy=event->wheel.y;
#if SDL_VERSION_ATLEAST(2,0,18)
        if(event->wheel.preciseX || !event->wheel.x)dx=event->wheel.preciseX;
        if(event->wheel.preciseY || !event->wheel.y)dy=event->wheel.preciseY;
#endif
        if(!isfinite(dx)||!isfinite(dy)||(!dx&&!dy)) return 0;
        if(event->wheel.direction==SDL_MOUSEWHEEL_FLIPPED){ dx=-dx;dy=-dy; }
        if(shift && !dx){ dx=-dy;dy=0; }
        dx=fmax(-32.0,fmin(32.0,dx));dy=fmax(-32.0,fmin(32.0,dy));
        fprintf(out,"WHEEL %.6f %.6f %.6f %.6f\n",ntv_pointer_unit((double)mouse_x/width),ntv_pointer_unit((double)mouse_y/height),dx,dy);fflush(out);return 1;
    }
    return 0;
}
#endif
