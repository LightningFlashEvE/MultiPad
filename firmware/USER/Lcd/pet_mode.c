#include "pet_mode.h"
#include "pet_care.h"
#include "live_oled.h"
#include "lcd_user.h"
#include "screen_readback.h"
#include <stddef.h>
#include <stdlib.h>
#include <string.h>

#include "pet_art.inc"

enum {
    SLICE_ROWS = 4,
    FRAME_MS = 48,
    BALL_PUSH_FRAME_MS = 24,
    SLEEP_AFTER_MS = 45000,
    DAYDREAM_MS = 15000,
    GAZE_OWNER_MS = 8000,
    AUTO_SLEEP_ENERGY = 40,
    RECOVERED_ENERGY = 70,
    AUTO_TOY_MIN_MS = 25000,
    AUTO_TOY_SPREAD_MS = 20000,
    AUTO_TOY_OWNER_QUIET_MS = 10000,
    ENCODER_HOLD_MS = 1200,
    HEAD_PAT_MS = 1200,
    RUB_REWARD_MS = 3000,
    RUB_CENTER = 3,
    RUB_LAST = 7,
    GROUND = 139,
    WALK_MIN = 46,
    WALK_MAX = 274,
    RUN_BRAKE_DISTANCE = 24,
    RUN_DURATION_MS = 2300,
    DIRTY_MARGIN = 38,
    DIRTY_TOP = 73,
    DIRTY_BOTTOM = 147,
    FRUIT_COUNT = 8,
    FRUIT_RADIUS = 9,
    FRUIT_GROUND = 129,
    FALL_MS = 650,
    FRUIT_EAT_MS = 850,
    STOCK_NOTICE_MS = 2200,
    STOCK_NOTICE_X = 132,
    STOCK_NOTICE_Y = 7,
    STOCK_NOTICE_WIDTH = 56,
    STOCK_NOTICE_HEIGHT = 24
};

#define RGB565(r, g, b) (((r) >> 3) << 11 | ((g) >> 2) << 5 | ((b) >> 3))
#define HEX565(rgb) RGB565(((rgb) >> 16) & 255, ((rgb) >> 8) & 255, (rgb) & 255)

#include "pet_scene_art.inc"

_Static_assert(sizeof(fruit_art) / sizeof(fruit_art[0]) == FRUIT_COUNT, "Each key needs fruit art");

typedef struct {
    int16_t x;
    int8_t length;
    uint8_t rows, radius, strength;
} FloorShadow;

typedef struct {
    uint16_t left, right, row, bottom;
    int16_t x, y, hutch_x, hutch_y, table_x, table_y, lamp_x, lamp_y, ball_x;
    int8_t direction;
    uint8_t sprite;
    PetAction action;
    uint32_t elapsed;
    PetFloorFood foods[PET_FLOOR_CAPACITY];
    uint8_t food_count, hour, minute, season, scene, visible_toys, using_toy, carrot_drop, ball_drop;
    uint8_t pat_kind, pat_phase, stock_notice, ball_squash;
    bool bowl, patting, lamp_installed, lamp_lit;
    FloorShadow rabbit_shadow, ball_shadow;
} PetFrame;

static bool active;
static PetAction action;
static int16_t dance_origin;
static int8_t dance_direction;
static uint32_t dance_random = 0x41c64e6d;
static uint32_t action_since, last_input, last_owner_input, last_frame, last_motion, frames;
static uint32_t toy_cooldown_since, toy_cooldown_ms;
static int16_t x, y, last_x, approach_x, approach_y;
static uint16_t approach_travel, approach_distance;
static int8_t direction;
static uint32_t walk_remainder;
static PetFrame frame;
static uint8_t pixels[LCD_WIDTH * SLICE_ROWS * 2];
static uint16_t scene_palette[24];
static uint8_t hour = 8, minute, season;
static bool pendant_lit;
static uint32_t clock_anchor;
static uint16_t nursery_palette[sizeof(pet_palette) / sizeof(pet_palette[0])];
static bool redraw_scene;
enum { FOOD_FALLING, FOOD_LANDED, FOOD_EATING };
typedef struct {
    uint32_t dropped_at;
    int16_t x;
    uint8_t id, stage, source;
} FloorFood;
typedef struct {
    FloorFood foods[PET_FLOOR_CAPACITY];
    uint32_t toy_dropped_at[2];
    uint16_t ball_x;
    uint8_t count, toy_source[2], toy_falling, awaiting_play, last_toy;
} PetFloor;
static PetFloor floors[PET_SCENE_COUNT];
static uint8_t fruit, keys_seen, stock_notice;
static uint32_t stock_notice_at;
static uint32_t key_at[PET_KEY_COUNT];

static PetFloor *current_floor(void) { return &floors[pet_care_get()->scene]; }

static bool encoder_down, encoder_rotated, encoder_toggled, encoder_claimed, encoder_cancelled;
static uint32_t encoder_since;
static bool head_pat_active;
static uint32_t head_pat_started, head_pat_last, head_pat_reward_at;
static uint8_t head_pat_kind, rub_index;
static bool hand_on_encoder;
static bool unattended(uint32_t now) { return now - last_owner_input >= PET_CARE_GRACE_MS; }
static bool wants_food(void) { return pet_care_get()->satiety < 90; }
static bool wants_play(void) { return pet_care_get()->mood < 90 && pet_care_get()->energy > 15; }

static bool manual_idle;
static PetEvent events[PET_EVENT_CAPACITY];
static uint32_t event_sequence;
static uint8_t event_count;

enum { SOURCE_AUTOMATIC, SOURCE_PHYSICAL, SOURCE_MCP };
enum { TOY_IDLE, TOY_APPROACHING, TOY_USING };
enum { TOY_RABBIT_HUTCH = 1, NURSERY_TABLE = 3, ANY_SCENE = 255, CARROT_X = 103, CARROT_Y = 131 };
enum { BALL_HOME_X = 174, BALL_Y = 127, BALL_HALF_WIDTH = 13, BALL_HALF_HEIGHT = 12, BALL_PUSH_TRAVEL = 44,
       BALL_CONTACT = 30, BALL_EMBRACE = 6, BALL_PUSH_MS = 1500, BALL_REACH_MS = 550, BALL_STEP_IN_MS = 400,
       BALL_HUG_MS = 3250, BALL_RELEASE_MS = 500, BALL_LIFT_OFF_MS = 125,
       BALL_HUG_AT = BALL_PUSH_MS + BALL_REACH_MS, BALL_RELEASE_AT = BALL_HUG_AT + BALL_HUG_MS };
enum { OK = 0, INVALID = 3, BUSY = 4, INACTIVE = 5 };

typedef struct {
    uint8_t id, scene;
    int16_t target_x;
    int8_t facing;
    PetAction activity;
    uint16_t duration_ms;
    int8_t energy_delta;
} PetToy;

static const PetToy toys[] = {
    {TOY_RABBIT_HUTCH, PET_NURSERY, 0, -1, PET_SLEEP, 4500, 12},
    {TOY_CARROT, ANY_SCENE, CARROT_X - 23, 1, PET_EAT, 2400, -1},
    {NURSERY_TABLE, PET_NURSERY, 98, -1, PET_INSPECT_TABLE, 3400, 0},
    {TOY_STRESS_BALL, ANY_SCENE, 0, 1, PET_WALK, BALL_RELEASE_AT + BALL_RELEASE_MS, -1}
};
static const PetToy *active_toy;
static uint8_t toy_phase, toy_source, walk_stops;
static int16_t ball_origin;
static int8_t ball_direction;

static bool is_room_toy(uint8_t id) { return id == TOY_CARROT || id == TOY_STRESS_BALL; }

static unsigned toy_index(uint8_t toy) { return toy == TOY_STRESS_BALL; }

static void defer_auto_play(uint32_t now) {
    toy_cooldown_since = now;
    toy_cooldown_ms = AUTO_TOY_MIN_MS + (dance_random >> 16) % (AUTO_TOY_SPREAD_MS + 1);
}

uint16_t pet_mode_ball_x(void) {
    uint16_t ball = current_floor()->ball_x;
    return ball ? ball : BALL_HOME_X;
}
static bool bedtime, return_for_garden_food;
static uint32_t timed_duration_ms;
static uint8_t timed_energy_target;

static bool hungry(void) { return pet_care_get()->satiety < 100; }

static const PetToy *find_toy(uint8_t id) {
    for (unsigned i = 0; i < sizeof(toys) / sizeof(toys[0]); i++)
        if (toys[i].id == id && (toys[i].scene == ANY_SCENE || toys[i].scene == pet_care_get()->scene)) return toys + i;
    return NULL;
}

static void record_event(PetEventKind kind, uint8_t value, uint8_t source, uint8_t detail) {
    const uint32_t sequence = ++event_sequence;
    events[(sequence - 1) % PET_EVENT_CAPACITY] =
        (PetEvent){sequence, HAL_GetTick(), kind, value, source, detail};
    if (event_count < PET_EVENT_CAPACITY) event_count++;
}

uint8_t pet_mode_events(uint32_t after, PetEvent *out, bool *overrun, bool *more) {
    const uint32_t before_oldest = event_sequence - event_count;
    *overrun = after < before_oldest || after > event_sequence;
    if (*overrun) after = before_oldest;
    const uint32_t available = event_sequence - after;
    *more = available > PET_EVENTS_PER_REPLY;
    const uint8_t count = *more ? PET_EVENTS_PER_REPLY : (uint8_t)available;
    for (uint8_t i = 0; i < count; i++) out[i] = events[(after + i) % PET_EVENT_CAPACITY];
    return count;
}

static void set_action_from(PetAction next, uint32_t now, uint8_t source) {
    if (next == PET_RUN &&
        (direction < 0 ? x - WALK_MIN : WALK_MAX - x) <= RUN_BRAKE_DISTANCE) direction = -direction;
    if (next == PET_BINKY) {
        dance_origin = x;
        dance_direction = x < WALK_MIN + 36 ? 1 : x > WALK_MAX - 36 ? -1 : direction;
        direction = dance_direction;
    }
    if (next != PET_SLEEP || !bedtime) timed_duration_ms = timed_energy_target = 0;
    action = next;
    action_since = now;
    manual_idle = next == PET_IDLE && source == SOURCE_MCP;
    record_event(PET_EVENT_ACTION, next, source, fruit);
}

static void set_action(PetAction next, uint32_t now) {
    set_action_from(next, now, SOURCE_AUTOMATIC);
}

static void end_toy(bool interrupted, uint8_t source, uint32_t now);

static void change_background(uint8_t scene, uint8_t source) {
    const uint8_t previous = pet_care_get()->scene;
    if (scene == previous) return;
    end_toy(true, source, HAL_GetTick());
    if (fruit) {
        if (current_floor()->foods[0].stage == FOOD_EATING) current_floor()->foods[0].stage = FOOD_LANDED;
        fruit = 0;
        set_action_from(PET_IDLE, HAL_GetTick(), source);
    }
    pet_care_set_scene(scene);
    redraw_scene = true;
    record_event(PET_EVENT_SCENE, scene, source, previous);
}

static void end_toy(bool interrupted, uint8_t source, uint32_t now) {
    if (!active_toy) return;
    const bool room_toy = is_room_toy(active_toy->id);
    if (room_toy) defer_auto_play(now);
    record_event(room_toy ? PET_EVENT_TOY_FINISHED : PET_EVENT_DECORATION_FINISHED,
                 active_toy->id, source, interrupted);
    bool leave_table = !interrupted && active_toy->id == NURSERY_TABLE;
    active_toy = NULL;
    toy_phase = TOY_IDLE;
    bedtime = false;
    return_for_garden_food = false;
    if (!leave_table) y = GROUND;
    else direction = 1;
    last_input = now;
    set_action_from(leave_table ? PET_WALK : PET_IDLE, now, source);
}

static int16_t target_x(void) {
    if (active_toy->id == NURSERY_TABLE) return pet_care_get()->table_x;
    if (active_toy->id == TOY_STRESS_BALL) return ball_origin - ball_direction * BALL_CONTACT;
    return active_toy->id == TOY_RABBIT_HUTCH ? (int16_t)pet_care_get()->hutch_x : active_toy->target_x;
}

static int16_t target_y(void) {
    if (active_toy->id == NURSERY_TABLE) return pet_care_get()->table_y;
    return active_toy->id == TOY_RABBIT_HUTCH ? pet_care_get()->hutch_y : GROUND;
}

static void aim_at_activity(void) {
    approach_x = x;
    approach_y = y;
    const int dx = target_x() - x, dy = target_y() - y;
    approach_distance = abs(dx) > abs(dy) ? abs(dx) : abs(dy);
    approach_travel = walk_remainder = 0;
    if (dx) direction = dx > 0 ? 1 : -1;
}

static void start_toy(const PetToy *toy, bool long_sleep, uint8_t source, uint32_t now) {
    if (is_room_toy(toy->id)) {
        current_floor()->awaiting_play &= ~toy->id;
        current_floor()->last_toy = toy->id;
    }
    if (toy->id == TOY_STRESS_BALL) {
        ball_origin = pet_mode_ball_x();
        ball_direction = ball_origin <= BALL_HOME_X ? 1 : -1;
    }
    active_toy = toy;
    toy_source = source;
    bedtime = long_sleep;
    toy_phase = TOY_APPROACHING;
    aim_at_activity();
    last_input = now;
    record_event(is_room_toy(toy->id) ? PET_EVENT_TOY_STARTED : PET_EVENT_DECORATION_STARTED,
                 toy->id, source, 0);
    set_action_from(PET_WALK, now, source);
}

static void place_toy(uint8_t id, bool place, uint8_t source, uint32_t now) {
    const uint8_t scene = pet_care_get()->scene, placed = pet_care_get()->placed[scene];
    PetFloor *floor = current_floor();
    if (place) {
        const unsigned index = toy_index(id);
        pet_care_set_toys(scene, placed | id);
        if (id == TOY_STRESS_BALL) floor->ball_x = BALL_HOME_X;
        floor->awaiting_play |= id;
        floor->toy_falling |= id;
        floor->toy_dropped_at[index] = now;
        floor->toy_source[index] = source;
    } else {
        if (active_toy && active_toy->id == id) end_toy(true, source, now);
        pet_care_set_toys(scene, placed & ~id);
        floor->awaiting_play &= ~id;
        floor->toy_falling &= ~id;
    }
    defer_auto_play(now);
    last_owner_input = last_input = now;
    record_event(place ? PET_EVENT_TOY_PLACED : PET_EVENT_TOY_REMOVED, id, source, scene);
}

static uint8_t deploy_toy(uint8_t id, bool place_only, uint8_t source, uint32_t now) {
    if (!is_room_toy(id)) return INVALID;
    const bool placed = (pet_care_get()->placed[pet_care_get()->scene] & id) != 0;
    if (!place_only || !placed) place_toy(id, !placed, source, now);
    return OK;
}

static void request_ball_play(uint8_t source, uint32_t now) {
    PetFloor *floor = current_floor();
    if ((floor->awaiting_play & TOY_STRESS_BALL) || (active_toy && active_toy->id == TOY_STRESS_BALL)) return;
    floor->awaiting_play |= TOY_STRESS_BALL;
    floor->toy_source[toy_index(TOY_STRESS_BALL)] = source;
    last_owner_input = last_input = now;
}

static void visit_hutch(bool long_sleep, uint8_t source, uint32_t now) {
    const bool left_food = pet_care_get()->scene == PET_GARDEN && current_floor()->count;
    if (active_toy && active_toy->id == TOY_RABBIT_HUTCH) {
        if (long_sleep) bedtime = true;
        return;
    }
    end_toy(true, source, now);
    change_background(PET_NURSERY, source);
    start_toy(find_toy(TOY_RABBIT_HUTCH), long_sleep, source, now);
    return_for_garden_food = long_sleep && left_food;
}

uint8_t pet_mode_move_hutch(uint16_t new_x, uint16_t new_y) {
    if (!active) return INACTIVE;
    if (new_x == pet_care_get()->hutch_x && new_y == pet_care_get()->hutch_y) return OK;
    if (!pet_care_move_hutch(new_x, new_y)) return INVALID;
    if (active_toy && active_toy->id == TOY_RABBIT_HUTCH) {
        if (toy_phase == TOY_APPROACHING) aim_at_activity();
        else { x = new_x; y = new_y; }
    }
    if (pet_care_get()->scene == PET_NURSERY) redraw_scene = true;
    record_event(PET_EVENT_DECORATION_MOVED, TOY_RABBIT_HUTCH, SOURCE_MCP, PET_NURSERY);
    return OK;
}

uint8_t pet_mode_move_furniture(uint8_t item, uint16_t new_x, uint16_t new_y) {
    if (!active || pet_care_get()->scene != PET_NURSERY) return BUSY;
    if (!pet_care_move_furniture(item, new_x, new_y)) return INVALID;
    if (item == PET_TABLE && active_toy && active_toy->id == NURSERY_TABLE) {
        if (toy_phase == TOY_APPROACHING) aim_at_activity();
        else { x = new_x; y = new_y; }
    }
    redraw_scene = true;
    return OK;
}

static void start_mode(uint32_t now) {
    active = true;
    x = last_x = 78;
    y = GROUND;
    direction = 1;
    frames = walk_remainder = 0;
    last_owner_input = last_input = last_frame = last_motion = now;
    defer_auto_play(now);
    fruit = keys_seen = walk_stops = 0;
    redraw_scene = true;
    set_action(PET_WALK, now);
    frame = (PetFrame){0};
}

void pet_mode_restore(void) {
    if (pet_care_get()->pet_mode_enabled) start_mode(HAL_GetTick());
}

static void set_mode(bool enabled, uint8_t source, uint32_t now) {
    if (active == enabled) return;
    if (encoder_down && source != SOURCE_PHYSICAL) encoder_cancelled = true;
    hand_on_encoder = head_pat_active = false;
    stock_notice = 0;
    record_event(PET_EVENT_MODE, enabled, source, 0);
    live_oled_mode_changed();
    if (enabled) {
        start_mode(now);
    } else {
        end_toy(true, source, now);
        if (fruit && current_floor()->foods[0].stage == FOOD_EATING) current_floor()->foods[0].stage = FOOD_LANDED;
        fruit = 0;
        active = false;
    }
    pet_care_set_mode(enabled);
    if (!enabled) screen_readback_restore_work_color();
}

bool pet_mode_is_active(void) { return active; }
uint16_t pet_mode_timed_remaining(void) {
    if (!active || !timed_duration_ms) return 0;
    const uint32_t elapsed = bedtime && action != PET_SLEEP ? 0 : HAL_GetTick() - action_since;
    return elapsed < timed_duration_ms ? (uint16_t)((timed_duration_ms - elapsed + 999u) / 1000u) : 0;
}

uint16_t pet_mode_action_age(void) {
    uint32_t age = HAL_GetTick() - action_since;
    return age < 65535 ? (uint16_t)age : 65535;
}

// The feet leave the floor after the crouch. Position remains continuous through the aerial turn.
static unsigned dance_travel(uint32_t age) {
    return age <= 125 ? 0 : age >= 812 ? 36 : (age - 125) * 36 / 687;
}

static int dance_lift(uint32_t age) {
    if (age <= 125 || age >= 812) return 0;
    uint32_t t = age - 125;
    return (int)(96 * t * (687 - t) / (687 * 687));
}

PetAction pet_mode_action(void) { return active ? action : PET_IDLE; }
uint16_t pet_mode_x(void) { return active ? (uint16_t)x : 0; }
uint8_t pet_mode_y(void) { return active ? (uint8_t)y : GROUND; }
uint32_t pet_mode_frames(void) { return frames; }
uint8_t pet_mode_fruit(void) { return active ? fruit : 0; }
uint8_t pet_mode_hour(void) { return hour; }
uint8_t pet_mode_minute(void) { return minute; }
bool pet_mode_is_bedtime(void) { return bedtime; }
uint8_t pet_mode_season(void) { return season; }
uint8_t pet_mode_queue_depth(void) { return active ? current_floor()->count - (fruit != 0) : 0; }

uint8_t pet_mode_room_drop(uint8_t scene, uint8_t toy) {
    const PetFloor *floor = &floors[scene];
    const uint32_t elapsed = HAL_GetTick() - floor->toy_dropped_at[toy_index(toy)];
    return !(floor->toy_falling & toy) || elapsed >= FALL_MS ? 100 : elapsed * 100 / FALL_MS;
}

uint8_t pet_mode_toy_drop(void) {
    const uint8_t scene = pet_care_get()->scene;
    const uint8_t carrot = pet_mode_room_drop(scene, TOY_CARROT), ball = pet_mode_room_drop(scene, TOY_STRESS_BALL);
    return carrot < ball ? carrot : ball;
}

uint8_t pet_mode_room_flags(void) {
    return (direction > 0 ? 1 : 0) | (floors[PET_GARDEN].awaiting_play ? 2 : 0) |
           (floors[PET_NURSERY].awaiting_play ? 4 : 0);
}

uint8_t pet_mode_room_foods(uint8_t scene, PetFloorFood *out) {
    const PetFloor *floor = &floors[scene];
    uint32_t now = HAL_GetTick();
    for (unsigned i = 0; i < floor->count; i++) {
        const FloorFood *food = floor->foods + i;
        const uint32_t age = now - food->dropped_at;
        const int16_t y = food->stage == FOOD_FALLING && age < FALL_MS
            ? (int16_t)((FRUIT_GROUND + FRUIT_RADIUS) * age * (age + FALL_MS) / (2u * FALL_MS * FALL_MS)) - FRUIT_RADIUS
            : FRUIT_GROUND;
        out[i] = (PetFloorFood){food->x, y, food->id, food->stage};
    }
    return floor->count;
}
uint8_t pet_mode_foods(PetFloorFood *out) { return pet_mode_room_foods(pet_care_get()->scene, out); }
uint8_t pet_mode_active_toy(void) { return active_toy ? active_toy->id : 0; }
uint8_t pet_mode_toy_phase(void) { return toy_phase; }

static uint16_t head_pat_remaining(uint32_t now) {
    if (hand_on_encoder) return HEAD_PAT_MS;
    uint32_t since = now - head_pat_last;
    return head_pat_active && since < HEAD_PAT_MS ? HEAD_PAT_MS - since : 0;
}

uint8_t pet_mode_head_pat_ticks(uint8_t *kind) {
    uint16_t remaining = head_pat_remaining(HAL_GetTick());
    *kind = remaining ? head_pat_kind : 0;
    return (remaining + 9) / 10;
}

uint8_t pet_mode_pat_phase(void) {
    uint32_t now = HAL_GetTick();
    uint16_t remaining = head_pat_remaining(now);
    if (!remaining) return 0;
    if (head_pat_kind && remaining > 200) return 2 + rub_index;
    return head_pat_phase(now - head_pat_started, remaining);
}

static void pat_head(uint8_t kind, uint8_t source, bool reward, uint32_t now) {
    const bool continuing_rub = kind && head_pat_kind && head_pat_remaining(now);
    if (reward || (continuing_rub && now - head_pat_reward_at >= RUB_REWARD_MS)) {
        pet_care_adjust(0, 0, 0, 1);
        head_pat_reward_at = now;
    }
    const bool starting = reward || !head_pat_remaining(now);
    if (starting) head_pat_started = now;
    head_pat_active = true;
    if (kind) {
        if (starting) rub_index = RUB_CENTER;
        if (kind == 1 && rub_index < RUB_LAST) rub_index++;
        if (kind == 2 && rub_index > 0) rub_index--;
    }
    head_pat_kind = kind;
    last_owner_input = last_input = head_pat_last = now;
    record_event(PET_EVENT_HEAD_PETTED, kind, source, 3);
}

bool pet_mode_encoder_button(bool down) {
    const uint32_t now = HAL_GetTick();
    if (down) {
        if (encoder_down) return encoder_claimed;
        encoder_down = true;
        encoder_since = now;
        encoder_rotated = encoder_toggled = encoder_cancelled = false;
        encoder_claimed = active;
    } else if (encoder_down) {
        encoder_down = false;
        if (hand_on_encoder) {
            hand_on_encoder = false;
            head_pat_last = now - (HEAD_PAT_MS - 200);
        }
        if (encoder_claimed && active && !encoder_cancelled && !encoder_rotated) {
            if (now - encoder_since >= ENCODER_HOLD_MS) set_mode(false, SOURCE_PHYSICAL, now);
            else if (now - encoder_since >= 40) pat_head(0, SOURCE_PHYSICAL, true, now);
        }
    } else return active;
    return encoder_claimed;
}

bool pet_mode_encoder_rotated(bool clockwise, bool pressed_detent) {
    if (!encoder_down) return active && pressed_detent;
    const bool first_detent = !encoder_rotated;
    encoder_rotated = true;
    if (encoder_claimed && active && !encoder_cancelled) {
        pat_head(clockwise ? 1 : 2, SOURCE_PHYSICAL, first_detent, HAL_GetTick());
        hand_on_encoder = true;
    }
    return encoder_claimed || encoder_cancelled || encoder_toggled;
}

static uint8_t queue_fruit(uint8_t requested, uint8_t source, uint32_t now) {
    if (!pet_care_get()->stock[requested - 1]) {
        stock_notice = requested;
        stock_notice_at = now;
        return PET_STATUS_OUT_OF_STOCK;
    }
    PetFloor *floor = current_floor();
    if (floor->count == PET_FLOOR_CAPACITY) return BUSY;
    if (!pet_care_take_snack(requested)) return BUSY;
    stock_notice = 0;
    if (bedtime && wants_food()) end_toy(true, source, now);
    /* Choose the closest free landing site to the original toss, keeping fruit distinct. */
    const int preferred = x + (requested % 2 ? 77 : -77);
    int best = 0, shortest = LCD_WIDTH * 2;
    for (int lane = 0; lane < PET_FLOOR_CAPACITY; lane++) {
        const int candidate = 41 + lane * 34;
        bool free = true;
        for (unsigned i = 0; i < floor->count; i++) if (floor->foods[i].x == candidate) free = false;
        int dist = candidate > preferred ? candidate - preferred : preferred - candidate;
        if (free && dist < shortest) { best = candidate; shortest = dist; }
    }
    floor->foods[floor->count++] = (FloorFood){now, best, requested, FOOD_FALLING, source};
    last_owner_input = last_input = now;
    record_event(PET_EVENT_FRUIT_QUEUED, requested, source, pet_mode_queue_depth());
    return OK;
}

static uint8_t trigger_key(uint8_t key, uint8_t source, uint32_t now) {
    const uint8_t item = pet_care_get()->bindings[key];
    record_event(PET_EVENT_KEY, key + 1, source, item);
    if (!item) return OK;
    if (item <= FRUIT_COUNT) return queue_fruit(item, source, now);
    if (item == ITEM_HUTCH) {
        if (fruit) return BUSY;
        visit_hutch(false, source, now);
        last_owner_input = now;
        return OK;
    }
    const uint8_t toy = item == ITEM_STRESS_BALL ? TOY_STRESS_BALL : TOY_CARROT;
    const uint8_t result = deploy_toy(toy, false, source, now);
    const uint8_t scene = pet_care_get()->scene;
    // The desktop AI uses this event to follow up on ball placement.
    if (result == OK && toy == TOY_STRESS_BALL && (pet_care_get()->placed[scene] & toy))
        record_event(PET_EVENT_TOY_PLAY_REQUESTED, toy, source, scene | PET_TOY_REQUEST_PLACED);
    return result;
}

bool pet_mode_key_down(uint8_t key) {
    if (!active || key >= PET_KEY_COUNT) return false;
    const uint32_t now = HAL_GetTick();
    const uint8_t bit = (uint8_t)(1u << key);
    if (!(keys_seen & bit) || now - key_at[key] >= 65) {
        keys_seen |= bit;
        key_at[key] = now;
        trigger_key(key, SOURCE_PHYSICAL, now);
    }
    return pet_care_get()->bindings[key] != 0;
}

static void set_scene_value(uint8_t value, bool change_season, uint8_t source) {
    uint8_t *current = change_season ? &season : &hour;
    if (*current == value) return;
    record_event(change_season ? PET_EVENT_SEASON : PET_EVENT_HOUR, value, source, *current);
    *current = value;
    redraw_scene = true;
}

static bool nursery_night(void) { return hour < 6 || hour >= 19; }

static void set_lamp_light(bool lit) {
    if (pendant_lit == lit) return;
    pendant_lit = lit;
    redraw_scene = true;
}

bool pet_mode_lamp_is_lit(void) {
    return pet_care_get()->pendant_lamp && pendant_lit;
}

bool pet_mode_toggle_lamp(void) {
    if (!active || !pet_care_get()->pendant_lamp) return false;
    set_lamp_light(!pendant_lit);
    last_owner_input = HAL_GetTick();
    return true;
}

static void set_time(uint16_t minutes, uint8_t source) {
    const bool was_night = nursery_night();
    if (minute != minutes % 60) redraw_scene = true;
    minute = minutes % 60;
    set_scene_value(minutes / 60, false, source);
    if (was_night != nursery_night()) set_lamp_light(nursery_night());
}

void pet_mode_cycle_background(int8_t step) {
    if (!active) return;
    change_background((pet_care_get()->scene + PET_SCENE_COUNT + step) % PET_SCENE_COUNT, SOURCE_PHYSICAL);
    last_owner_input = last_input = HAL_GetTick();
}

void pet_mode_adjust_scene(int8_t direction_step, bool change_season) {
    if (!active) return;
    if (change_season) {
        set_scene_value((season + 4 + direction_step) % 4, true, SOURCE_PHYSICAL);
        last_owner_input = HAL_GetTick();
    } else if (!pet_care_get()->follow_time) {
        set_time(((hour + 24 + direction_step) % 24) * 60, SOURCE_PHYSICAL);
        last_owner_input = HAL_GetTick();
    }
}

uint8_t pet_mode_control(uint8_t opcode, uint8_t value) {
    if (opcode == 31) return active && pet_care_buy_snacks(value) ? OK : INVALID;
    enum { MODE = 1, FEED, PLAY, HOUR, SEASON, SCENE, DEPLOY_TOY, BIND_KEY, FOLLOW_CLOCK, PLAY_TOY = 11, TRIGGER_KEY, PLACE_TOY, VISIT_HUTCH = 15, CLOCK_BASE = 16, PAT_HEAD = 22, SET_SATIETY, SET_ENERGY, SET_MOOD, SET_AFFECTION, SET_PENDANT_LAMP = 28, TOGGLE_PENDANT_LAMP = 32, AUTO_PLAY_TOY };
    const uint32_t now = HAL_GetTick();
    if (opcode == MODE && value <= 1) {
        set_mode(value != 0, SOURCE_MCP, now);
        return OK;
    }
    if (!active) return INACTIVE;
    if (opcode >= SET_SATIETY && opcode <= SET_AFFECTION) {
        if (value > 100) return INVALID;
        return pet_care_set_stat(opcode - SET_SATIETY, value) ? OK : BUSY;
    }
    if (opcode >= CLOCK_BASE && opcode <= CLOCK_BASE + 5) {
        const uint16_t minutes = ((opcode - CLOCK_BASE) << 8) | value;
        if (!pet_care_get()->follow_time || minutes >= 1440) return INVALID;
        set_time(minutes, SOURCE_MCP);
        clock_anchor = now;
        return OK;
    }
    switch (opcode) {
        case SET_PENDANT_LAMP:
            if (value > 1) return INVALID;
            if (pet_care_get()->pendant_lamp != (bool)value) {
                pet_care_set_pendant_lamp(value != 0);
                set_lamp_light(value && nursery_night());
                redraw_scene = true;
            }
            return OK;
        case TOGGLE_PENDANT_LAMP:
            return !value && pet_mode_toggle_lamp() ? OK : INVALID;
        case PAT_HEAD:
            if (value == 5 || value == 6) {
                if (!hand_on_encoder && head_pat_remaining(now) && head_pat_kind)
                    head_pat_last = value == 5 ? now - (HEAD_PAT_MS - 200) : now;
                return OK;
            }
            if (value >= 8 && value < 24) {
                if (!hand_on_encoder) {
                    pat_head(value < 16 ? 1 : 2, SOURCE_MCP, false, now);
                    rub_index = value & 7;
                }
                return OK;
            }
            if (value > 4) return INVALID;
            if (hand_on_encoder) return BUSY;
            pat_head(value > 2 ? value - 2 : value, SOURCE_MCP, value <= 2, now);
            return OK;
        case FEED:
            if (!value || value > FRUIT_COUNT) return INVALID;
            return queue_fruit(value, SOURCE_MCP, now);
        case PLAY:
            if (value > PET_GROOM_EAR || value == PET_FALL || value == PET_FETCH) return INVALID;
            if (fruit || (value == PET_EAT && !hungry())) return BUSY;
            if (value == PET_INSPECT_TABLE) {
                if (pet_care_get()->scene != PET_NURSERY) return INVALID;
                if (active_toy) return BUSY;
                start_toy(find_toy(NURSERY_TABLE), false, SOURCE_MCP, now);
                return OK;
            }
            if (value == PET_SLEEP) {
                timed_duration_ms = timed_energy_target = 0;
                visit_hutch(true, SOURCE_MCP, now);
                return OK;
            }
            if (active_toy && !bedtime) return BUSY;
            if (bedtime) end_toy(true, SOURCE_MCP, now);
            last_input = now;
            walk_remainder = 0;
            set_action_from((PetAction)value, now, SOURCE_MCP);
            return OK;
        case HOUR:
            if (value >= 24 || pet_care_get()->follow_time) return INVALID;
            set_time(value * 60, SOURCE_MCP);
            return OK;
        case SEASON:
            if (value >= 4) return INVALID;
            set_scene_value(value, true, SOURCE_MCP);
            return OK;
        case SCENE:
            if (value >= PET_SCENE_COUNT) return INVALID;
            if (value == pet_care_get()->scene) return OK;
            change_background(value, SOURCE_MCP);
            last_owner_input = last_input = now;
            return OK;
        case DEPLOY_TOY:
        case PLACE_TOY:
            return deploy_toy(value, opcode == PLACE_TOY, SOURCE_MCP, now);
        case AUTO_PLAY_TOY:
        case PLAY_TOY: {
            const PetToy *toy = find_toy(value);
            const PetCare *care = pet_care_get();
            PetFloor *floor = current_floor();
            if (!toy || !is_room_toy(value) || !(care->placed[care->scene] & value)) return INVALID;
            if (opcode == AUTO_PLAY_TOY) {
                const bool can_pause = action == PET_IDLE || action == PET_WALK || action == PET_DAYDREAM ||
                    action == PET_GAZE_OWNER || action == PET_GROOM_FUR || action == PET_GROOM_EAR || action == PET_STAND_WATCH;
                if (!can_pause || active_toy || fruit || (floor->count && wants_food()) || head_pat_remaining(now) ||
                    (floor->toy_falling & value) || floor->awaiting_play || care->energy <= AUTO_SLEEP_ENERGY || care->satiety <= 25)
                    return BUSY;
                start_toy(toy, false, SOURCE_AUTOMATIC, now);
                return OK;
            }
            if (value == TOY_STRESS_BALL) {
                request_ball_play(SOURCE_MCP, now);
                return OK;
            }
            if ((floor->toy_falling & value) || (floor->count && wants_food()) || active_toy) return BUSY;
            start_toy(toy, false, SOURCE_MCP, now);
            last_owner_input = now;
            return OK;
        }
        case VISIT_HUTCH:
            if (value) return INVALID;
            if (fruit) return BUSY;
            visit_hutch(false, SOURCE_MCP, now);
            last_owner_input = now;
            return OK;
        case TRIGGER_KEY:
            return value < PET_KEY_COUNT ? trigger_key(value, SOURCE_MCP, now) : INVALID;
        case BIND_KEY:
            if ((value >> 4) >= PET_KEY_COUNT || (value & 15) > ITEM_STRESS_BALL) return INVALID;
            pet_care_bind(value >> 4, value & 15);
            return OK;
        case FOLLOW_CLOCK:
            if (value > 1) return INVALID;
            if (pet_care_get()->follow_time != (bool)value) {
                pet_care_follow_clock(value != 0);
                clock_anchor = now;
            }
            return OK;
        default:
            return INVALID;
    }
}

uint8_t pet_mode_play_timed(uint32_t packed) {
    const unsigned move = packed & 31u;
    const unsigned seconds = (packed >> 5) & 511u;
    const unsigned energy = packed >> 14;
    if (!seconds || seconds > 300 || (energy && (move != PET_SLEEP || energy < 40 || energy > 90)) ||
        (move != PET_SLEEP && move != PET_DAYDREAM && move != PET_GAZE_OWNER &&
         move != PET_GROOM_FUR && move != PET_GROOM_EAR)) return INVALID;
    const uint8_t status = pet_mode_control(3, (uint8_t)move);
    if (status == OK) {
        timed_duration_ms = seconds * 1000u;
        timed_energy_target = (uint8_t)energy;
        if (move == PET_SLEEP && action == PET_SLEEP) action_since = HAL_GetTick();
    }
    return status;
}

static void settle_drops(uint32_t now) {
    for (unsigned room = 0; room < PET_SCENE_COUNT; room++) {
        PetFloor *floor = floors + room;
        if ((floor->toy_falling & TOY_CARROT) && now - floor->toy_dropped_at[0] >= FALL_MS)
            floor->toy_falling &= ~TOY_CARROT;
        if ((floor->toy_falling & TOY_STRESS_BALL) && now - floor->toy_dropped_at[1] >= FALL_MS)
            floor->toy_falling &= ~TOY_STRESS_BALL;
        for (unsigned i = 0; i < floor->count; i++) {
            FloorFood *food = floor->foods + i;
            if (food->stage == FOOD_FALLING && now - food->dropped_at >= FALL_MS) {
                food->stage = FOOD_LANDED;
                record_event(PET_EVENT_FRUIT_DROPPED, food->id, food->source, room);
            }
        }
    }
}

static int16_t walking_step(uint32_t step_ms, uint8_t speed) {
    walk_remainder += step_ms * speed;
    const int16_t step = (int16_t)(walk_remainder / 1000);
    walk_remainder %= 1000;
    return direction * step;
}

static bool move_in_garden(uint32_t step_ms, uint8_t speed) {
    x += walking_step(step_ms, speed);
    if ((direction < 0 && x <= WALK_MIN) || (direction > 0 && x >= WALK_MAX)) {
        x = direction < 0 ? WALK_MIN : WALK_MAX;
        direction = -direction;
        return true;
    }
    return false;
}

static void update_ball_play(PetFloor *floor, uint32_t elapsed) {
    const int gap = BALL_CONTACT - BALL_EMBRACE;
    int distance = BALL_EMBRACE;
    if (elapsed < BALL_PUSH_MS) {
        floor->ball_x = ball_origin + ball_direction * (int)(BALL_PUSH_TRAVEL * elapsed / BALL_PUSH_MS);
        distance = BALL_CONTACT;
    } else {
        floor->ball_x = ball_origin + ball_direction * BALL_PUSH_TRAVEL;
        if (elapsed < BALL_PUSH_MS + BALL_STEP_IN_MS)
            distance = BALL_CONTACT - (int)(gap * (elapsed - BALL_PUSH_MS) / BALL_STEP_IN_MS);
        else if (elapsed > BALL_RELEASE_AT + BALL_LIFT_OFF_MS)
            distance += (int)(gap * (elapsed - BALL_RELEASE_AT - BALL_LIFT_OFF_MS) / (BALL_RELEASE_MS - BALL_LIFT_OFF_MS));
    }
    x = (int)floor->ball_x - ball_direction * distance;
}

static void update_action(uint32_t now, uint32_t step_ms) {
    const uint32_t elapsed = now - action_since;
    PetFloor *floor = current_floor();
    if (!active_toy && y < GROUND) {
        int step = abs(walking_step(step_ms, 56));
        if (step > GROUND - y) step = GROUND - y;
        y += step;
        x += step;
        return;
    }
    const bool ball_requested = (floor->awaiting_play & TOY_STRESS_BALL) != 0;
    if (!ball_requested && bedtime && wants_food() && !floor->count && return_for_garden_food && floors[PET_GARDEN].count) {
        change_background(PET_GARDEN, SOURCE_AUTOMATIC);
        floor = current_floor();
    }
    const bool food_ready = wants_food() && floor->count && floor->foods[0].stage == FOOD_LANDED;
    const bool very_hungry = pet_care_get()->satiety <= 25;
    const bool playing_on_own = active_toy && toy_source == SOURCE_AUTOMATIC && is_room_toy(active_toy->id);
    if (food_ready && (bedtime || very_hungry || playing_on_own)) end_toy(true, SOURCE_AUTOMATIC, now);
    if (ball_requested && !(floor->toy_falling & TOY_STRESS_BALL) && !fruit && action != PET_BINKY &&
        !(floor->count && wants_food()) && (!active_toy || !is_room_toy(active_toy->id))) {
        const uint8_t source = floor->toy_source[toy_index(TOY_STRESS_BALL)];
        if (active_toy) end_toy(true, source, now);
        start_toy(find_toy(TOY_STRESS_BALL), false, source, now);
        return;
    }
    if (active_toy) {
        if (bedtime && action == PET_SLEEP &&
            (timed_duration_ms ? elapsed >= timed_duration_ms ||
                (timed_energy_target && pet_care_get()->energy >= timed_energy_target)
                : pet_care_get()->energy >= (toy_source == SOURCE_AUTOMATIC ? RECOVERED_ENERGY : 95))) {
            end_toy(false, SOURCE_AUTOMATIC, now);
            last_input = now;
            return;
        }
        if (toy_phase == TOY_APPROACHING) {
            approach_travel += abs(walking_step(step_ms, 78));
            if (approach_travel >= approach_distance) {
                x = target_x();
                y = target_y();
                direction = active_toy->id == TOY_STRESS_BALL ? ball_direction : active_toy->facing;
                toy_phase = TOY_USING;
                set_action(active_toy->activity, now);
            } else {
                x = approach_x + (target_x() - approach_x) * approach_travel / approach_distance;
                y = approach_y + (target_y() - approach_y) * approach_travel / approach_distance;
            }
        } else if (!bedtime && elapsed >= active_toy->duration_ms) {
            const bool played = is_room_toy(active_toy->id);
            pet_care_adjust(played ? -1 : 0, active_toy->energy_delta, played ? 6 : 0,
                played && toy_source != SOURCE_AUTOMATIC ? 1 : 0);
            end_toy(false, toy_source, now);
        } else if (active_toy->id == TOY_STRESS_BALL) {
            update_ball_play(floor, elapsed);
        }
        return;
    }
    if ((action != PET_BINKY || very_hungry) && !fruit && food_ready) {
        fruit = floor->foods[0].id;
        direction = floor->foods[0].x >= x ? 1 : -1;
        walk_remainder = 0;
        set_action(PET_FETCH, now);
        return;
    }
    if (action != PET_BINKY && !fruit && (floor->awaiting_play & TOY_CARROT) && !(floor->toy_falling & TOY_CARROT) &&
        wants_play() && !(floor->count && wants_food())) {
        start_toy(find_toy(TOY_CARROT), false, floor->toy_source[toy_index(TOY_CARROT)], now);
        return;
    }
    switch (action) {
        case PET_SLEEP:
            return;
        case PET_FALL: /* The old protocol used an exclusive action during a drop. */
            return;
        case PET_FETCH: {
            const int16_t feeding_distance = RABBIT_FRUIT_CONTACT_X - RABBIT_ANCHOR_X + FRUIT_RADIUS;
            const int16_t target = floor->foods[0].x - direction * feeding_distance;
            const int distance = target - x, step = abs(walking_step(step_ms, 88));
            if (abs(distance) > step) x += distance > 0 ? step : -step;
            else {
                x = target;
                floor->foods[0].stage = FOOD_EATING;
                set_action(PET_EAT, now);
            }
            return;
        }
        case PET_EAT:
            if (elapsed >= (fruit ? FRUIT_EAT_MS : 2100u)) {
                if (fruit) {
                    pet_care_eat_fruit(floor->foods[0].source != SOURCE_AUTOMATIC);
                    record_event(PET_EVENT_FRUIT_EATEN, fruit, floor->foods[0].source, pet_care_get()->scene);
                    floor->count--;
                    memmove(floor->foods, floor->foods + 1, floor->count * sizeof(FloorFood));
                }
                fruit = 0;
                last_input = now;
                set_action(PET_IDLE, now);
            }
            return;
        case PET_TRIP_ANGRY:
        case PET_GAZE_OWNER:
            if (elapsed >= (timed_duration_ms ? timed_duration_ms : action == PET_TRIP_ANGRY ? 2050u : GAZE_OWNER_MS)) {
                if (action == PET_TRIP_ANGRY) pet_care_adjust(0, -1, -4, 0);
                set_action(PET_IDLE, now);
            }
            return;
        case PET_BINKY:
            x = dance_origin + dance_direction * (int)dance_travel(elapsed);
            direction = elapsed >= 500 ? -dance_direction : dance_direction;
            if (elapsed >= 1125) set_action(PET_IDLE, now);
            return;
        case PET_GROOM_FUR:
        case PET_GROOM_EAR:
            if (elapsed >= (timed_duration_ms ? timed_duration_ms : action == PET_GROOM_FUR ? 2500u : 3000u)) set_action(PET_IDLE, now);
            return;
        case PET_STAND_WATCH:
            if (elapsed >= 3875) set_action(PET_IDLE, now);
            return;
        case PET_INSPECT_TABLE: return;
        case PET_JUMP:
        case PET_BLINK:
        case PET_DAYDREAM: {
            const uint32_t duration = action == PET_JUMP ? 500u : action == PET_BLINK ? 125u : timed_duration_ms ? timed_duration_ms : DAYDREAM_MS;
            if (elapsed >= duration) set_action(PET_IDLE, now);
            return;
        }
        case PET_RUN: {
            const int16_t boundary = direction < 0 ? WALK_MIN : WALK_MAX;
            const int16_t distance = direction * (boundary - x);
            if (elapsed >= RUN_DURATION_MS || distance <= 0) {
                set_action(PET_IDLE, now);
                return;
            }
            const uint8_t speed = distance >= RUN_BRAKE_DISTANCE ? 110 :
                30 + 80 * distance / RUN_BRAKE_DISTANCE;
            const int16_t step = walking_step(step_ms, speed);
            if (direction * step >= distance) {
                x = boundary;
                set_action(PET_IDLE, now);
            } else x += step;
            return;
        }
        case PET_FLEE:
            if (elapsed >= 2300) set_action(PET_IDLE, now);
            else if (elapsed >= 250) move_in_garden(step_ms, 145);
            return;
        case PET_IDLE:
        case PET_WALK:
            break;
    }

    const PetCare *care = pet_care_get();
    const uint8_t ready_toys = care->placed[care->scene] & ~floor->toy_falling;
    const bool food_waiting = floor->count && wants_food();
    if (care->energy <= AUTO_SLEEP_ENERGY && !food_waiting && now - last_input >= SLEEP_AFTER_MS) {
        visit_hutch(true, SOURCE_AUTOMATIC, now);
    } else if (ready_toys && !food_waiting && !very_hungry &&
               care->energy > AUTO_SLEEP_ENERGY && now - last_owner_input >= AUTO_TOY_OWNER_QUIET_MS &&
               now - toy_cooldown_since >= toy_cooldown_ms) {
        const uint8_t toy = (ready_toys & TOY_CARROT) && (floor->last_toy == TOY_STRESS_BALL || !(ready_toys & TOY_STRESS_BALL))
            ? TOY_CARROT : TOY_STRESS_BALL;
        start_toy(find_toy(toy), false, SOURCE_AUTOMATIC, now);
    } else if (action == PET_IDLE) {
        if (elapsed >= 1700) {
            if (x <= WALK_MIN) direction = 1;
            else if (x >= WALK_MAX) direction = -1;
            set_action(PET_WALK, now);
        }
    } else {
        if (move_in_garden(step_ms, 37) || elapsed >= 3600) {
            /* A short look toward the owner between walks. Most pauses stay idle. */
            walk_stops++;
            if (walk_stops % 2 == 1) {
                set_action(PET_DAYDREAM, now);
                return;
            }
            dance_random = dance_random * 1664525u + 1013904223u;
            unsigned dance_chance = 4 + pet_care_get()->mood * pet_care_get()->mood / 250;
            if (pet_care_get()->energy > 15 && (dance_random >> 16) % 100 < dance_chance) {
                set_action(PET_BINKY, now);
                return;
            }
            if (walk_stops % 8 == 6 && pet_care_get()->scene == PET_NURSERY)
                start_toy(find_toy(NURSERY_TABLE), false, SOURCE_AUTOMATIC, now);
            else if (walk_stops % 5 == 0) set_action(PET_GROOM_EAR, now);
            else if (walk_stops % 5 == 2) set_action(PET_GROOM_FUR, now);
            else if (walk_stops % 3 == 1) set_action(PET_STAND_WATCH, now);
            else set_action(walk_stops % 4 == 2 && pet_care_get()->affection < 90 ? PET_GAZE_OWNER : PET_IDLE, now);
        }
    }
}

static uint16_t blend(uint16_t from, uint16_t to, uint8_t part, uint8_t total) {
    const uint8_t rest = total - part;
    const uint16_t red = (((from >> 11) * rest + (to >> 11) * part) / total) << 11;
    const uint16_t green = ((((from >> 5) & 63) * rest + ((to >> 5) & 63) * part) / total) << 5;
    const uint16_t blue = ((from & 31) * rest + (to & 31) * part) / total;
    return red | green | blue;
}

static uint8_t ambient_darkness;

enum { LIGHT_STEP = 4, LIGHT_LEVELS = 15, SHADOW_TOP = GROUND - 1 };
typedef struct { int16_t x, y, width, floor; } LightBlocker;
typedef struct { uint16_t keep, red, green, blue; } LightTint;
static uint8_t nursery_levels[LCD_HEIGHT / LIGHT_STEP][LCD_WIDTH / LIGHT_STEP];
static LightTint nursery_tints[256];
static LightTint shadow_tints[LIGHT_LEVELS + 5];

static int light_limit(int value, int ceiling) {
    return value < 0 ? 0 : value > ceiling ? ceiling : value;
}

static void add_light_tint(LightTint *tint, uint16_t color, unsigned weight) {
    const unsigned keep = 32 - weight;
    tint->keep = tint->keep * keep >> 5;
    tint->red = (tint->red * keep >> 5) + (color >> 11) * weight * 8;
    tint->green = (tint->green * keep >> 5) + ((color >> 5) & 63) * weight * 8;
    tint->blue = (tint->blue * keep >> 5) + (color & 31) * weight * 8;
}

/* Sample the width of each light source at three points. Test floor rays against
 * the tabletop and bed hood in the same projection used to draw the scene. */
static int visible_light_rays(const LightBlocker blockers[2], int x, int y, int light_y, int tilt, bool pendant) {
    int visible = 3;
    for (int ray = -1; ray <= 1; ray++) {
        const int source_x = frame.lamp_x + ray * 6;
        for (unsigned i = 0; i < 2; i++) {
            const LightBlocker *block = &blockers[i];
            if (y < block->floor || block->y <= light_y) continue;
            const int cross = pendant ? source_x + (x - source_x) * (block->y - light_y) / (y - light_y)
                : x + ray * 7 - (y - block->y) * tilt / 64;
            if (abs(cross - block->x) <= block->width) {
                visible--;
                break;
            }
        }
    }
    return visible;
}

static void update_nursery_lighting(void) {
    static const uint16_t seasons[] = {0, HEX565(0xffdb82), HEX565(0xdd975e), HEX565(0xb6d7f1)};
    const int darkness = 2 + ambient_darkness * 18 / 56;
    for (unsigned i = 0; i < sizeof(shadow_tints) / sizeof(shadow_tints[0]); i++) {
        shadow_tints[i] = (LightTint){.keep = 256};
        add_light_tint(&shadow_tints[i], HEX565(0x382e35), i);
    }
    for (unsigned i = 0; i < 256; i++) {
        const int window = i >> 4, lamp = i & 15;
        LightTint tint = {.keep = 256};
        if (season) add_light_tint(&tint, seasons[season], 4);
        add_light_tint(&tint, HEX565(0x3f486a), darkness * light_limit(LIGHT_LEVELS - window - lamp, LIGHT_LEVELS) / LIGHT_LEVELS);
        add_light_tint(&tint, HEX565(0xffefd1), window * 6 / LIGHT_LEVELS);
        add_light_tint(&tint, HEX565(0xffcf8b), lamp * 8 / LIGHT_LEVELS);
        nursery_tints[i] = tint;
    }

    const int time = hour * 60 + minute;
    const int dawn = (time - 360) / 8, dusk = (1140 - time) / 8;
    const int sun = light_limit(dawn < dusk ? dawn : dusk, 12), tilt = (750 - time) / 8;
    const int lamp_y = frame.lamp_y + 31;
    const LightBlocker blockers[] = {
        {frame.table_x - 53, frame.table_y - 23, 35, frame.table_y + 7 < 116 ? 116 : frame.table_y + 7},
        {frame.hutch_x, frame.hutch_y - 31, 25, frame.hutch_y < 116 ? 116 : frame.hutch_y}
    };
    for (int y = 2; y < LCD_HEIGHT; y += LIGHT_STEP) {
        const int depth = y - 64, down = y - lamp_y;
        const int center = 140 + depth * tilt / 64, width = 34 + depth / 7;
        const int cone = 17 + down * 3 / 4;
        for (int x = 2; x < LCD_WIDTH; x += LIGHT_STEP) {
            int window = depth <= 0 ? 0 : sun * light_limit(width - abs(x - center), light_limit(depth, 15)) / 15;
            int lamp = 0;
            if (frame.lamp_lit) {
                const int offset = abs(x - frame.lamp_x);
                const int halo = 8 - (offset + abs(down) * 2) / 3;
                const int beam = down < 0 ? 0 : (LIGHT_LEVELS - down / 23) * light_limit(cone - offset, 28) / 28;
                lamp = beam > halo ? beam : halo;
                if (lamp && y >= 116) lamp = lamp * visible_light_rays(blockers, x, y, lamp_y, 0, true) / 3;
            }
            if (window && y >= 116) window = window * visible_light_rays(blockers, x, y, 64, tilt, false) / 3;
            nursery_levels[y / LIGHT_STEP][x / LIGHT_STEP] = (window << 4) | lamp;
        }
    }
}

static int window_cx, window_cy;
static bool window_night;

static void update_palette(void) {
    ambient_darkness = (scene_darkness_by_hour[hour] * (60 - minute) +
                        scene_darkness_by_hour[(hour + 1) % 24] * minute) / 60;
    if (pet_care_get()->scene == PET_NURSERY) {
        memcpy(nursery_palette, pet_palette, sizeof(nursery_palette));
        for (unsigned i = 0; i < 5; i++) {
            uint16_t a = window_hour_colors[hour * 5 + i];
            uint16_t b = window_hour_colors[((hour + 1) % 24) * 5 + i];
            nursery_palette[window_materials[i]] = blend(a, b, minute, 60);
        }
        window_night = nursery_night();
        int period = window_night ? 660 : 780;
        int t = (hour * 60 + minute + 1440 - (window_night ? 1140 : 360)) % 1440;
        window_cx = 99 + (80 * t + period / 2) / period;
        window_cy = 63 - (144 * t * (period - t) + period * period / 2) / (period * period);
        update_nursery_lighting();
        return;
    }
    const uint8_t start = hour / 3;
    const uint8_t end = (start + 1) % 8;
    const uint8_t sky_progress = (hour % 3) * 60 + minute;
    /* The original garden stores its base sky color before the other bands. */
    static const uint8_t sky_entries[] = {2, 3, 1, 4};
    for (uint8_t index = 0; index < 4; index++) {
        scene_palette[sky_entries[index]] = blend(sky_at_hour[start][index],
                                                  sky_at_hour[end][index], sky_progress, 180);
    }
    scene_palette[6] = blend(scene_palette[3], HEX565(0xffeade), 3, 8);
    scene_palette[7] = blend(scene_palette[6], HEX565(0xfffbf1), 2, 8);
    for (uint8_t index = 8; index < 24; index++) {
        scene_palette[index] = blend(garden_at_season[season][index - 8],
                                    HEX565(0x262446), ambient_darkness, 100);
    }
}

static RabbitClipId action_clip(uint32_t elapsed) {
    switch (action) {
        case PET_IDLE:
            if (manual_idle) return RABBIT_IDLE;
            return elapsed >= 1400 && elapsed < 1525 ? RABBIT_BLINK : RABBIT_DAYDREAM;
        case PET_WALK:
        case PET_FETCH: return RABBIT_WALK;
        case PET_SLEEP: return RABBIT_SLEEP;
        case PET_EAT: return RABBIT_EAT;
        case PET_FALL:
        case PET_JUMP: return RABBIT_JUMP;
        case PET_RUN: return RABBIT_RUN;
        case PET_BLINK: return RABBIT_BLINK;
        case PET_DAYDREAM: return RABBIT_DAYDREAM;
        case PET_FLEE: return RABBIT_FLEE;
        case PET_TRIP_ANGRY: return RABBIT_TRIP_ANGRY;
        case PET_STAND_WATCH: return RABBIT_STAND_WATCH;
        case PET_INSPECT_TABLE: return RABBIT_INSPECT_TABLE;
        case PET_BINKY: return RABBIT_BINKY;
        case PET_GROOM_FUR: return RABBIT_GROOM_FUR;
        case PET_GROOM_EAR: return RABBIT_GROOM_EAR;
        case PET_GAZE_OWNER: return RABBIT_GAZE_OWNER;
    }
    return RABBIT_IDLE;
}

static uint8_t sprite_frame(RabbitClipId id, uint32_t elapsed) {
    const RabbitClip *clip = &rabbit_clips[id];
    uint32_t tick = (elapsed / 1000) * RABBIT_TICK_RATE + (elapsed % 1000) * RABBIT_TICK_RATE / 1000;
    if (tick >= clip->duration) {
        if (!clip->loop) return clip->poses ? clip->poses[clip->count - 1] : clip->first + clip->count - 1;
        tick = clip->loop_start + (tick - clip->loop_start) % (clip->duration - clip->loop_start);
    }
    for (uint8_t index = 0; index < clip->count; index++) {
        if (tick < clip->ticks[index]) return clip->poses ? clip->poses[index] : clip->first + index;
        tick -= clip->ticks[index];
    }
    return clip->first;
}

typedef struct { int16_t left, top, right; } DirtyArea;

static void include_rect(DirtyArea *area, int x0, int y0, int width) {
    if (x0 < area->left) area->left = x0;
    if (x0 + width > area->right) area->right = x0 + width;
    if (y0 < area->top) area->top = y0;
}

static FloorShadow project_floor_shadow(const PetFrame *f, int x, int height, int radius) {
    if (x < 0 || x >= LCD_WIDTH) return (FloorShadow){0};
    const uint8_t levels = nursery_levels[GROUND / LIGHT_STEP][x / LIGHT_STEP];
    const int lamp = f->lamp_lit ? levels & 15 : 0, window = levels >> 4;
    if (!lamp && !window) return (FloorShadow){0};
    int length = ((750 - (f->hour * 60 + f->minute)) / 8) * height / 64;
    int rows = 7 + light_limit(height / 4 - 2, 8);
    if (lamp) {
        const int gap = SHADOW_TOP - f->lamp_y - 31 - height;
        const int clearance = gap > 20 ? gap : 20;
        const int projected = (x - f->lamp_x) * height / clearance;
        const int lamp_length = projected < 0 ? -light_limit(-projected, 38) : light_limit(projected, 38);
        const int lamp_rows = 7 + light_limit(20 * height / clearance - 2, 8);
        length = (lamp_length * lamp + length * window) / (lamp + window);
        rows = (lamp_rows * lamp + rows * window) / (lamp + window);
    }
    return (FloorShadow){x, length, rows, radius, (lamp > window ? lamp : window) + 4};
}

static void update_floor_shadows(PetFrame *f) {
    if (f->scene != PET_NURSERY) return;
    if (f->using_toy != TOY_RABBIT_HUTCH && f->using_toy != NURSERY_TABLE) {
        const int height = f->using_toy == TOY_STRESS_BALL && f->elapsed >= BALL_PUSH_MS ? 20 : 26;
        f->rabbit_shadow = project_floor_shadow(f, f->x, height + light_limit(GROUND - f->y, 18), 15);
    }
    if ((f->visible_toys & TOY_STRESS_BALL) && f->ball_drop == 100)
        f->ball_shadow = project_floor_shadow(f, f->ball_x, 18 - f->ball_squash, 9);
}

static void include_shadow(DirtyArea *area, PetFrame *next, const FloorShadow *shadow) {
    if (!shadow->rows) return;
    const int left = shadow->x + (shadow->length < 0 ? shadow->length : 0) - shadow->radius - 2;
    include_rect(area, left, SHADOW_TOP, abs(shadow->length) + 2 * shadow->radius + 5);
    if (next->bottom < SHADOW_TOP + shadow->rows) next->bottom = SHADOW_TOP + shadow->rows;
}

static int drop_offset(uint8_t progress) {
    return -(146 * (100 - progress) + 50) / 100;
}

static void include_toy(DirtyArea *area, const PetFrame *f, uint8_t toy) {
    if (!(f->visible_toys & toy)) return;
    if (toy == TOY_CARROT)
        include_rect(area, CARROT_X - 10, CARROT_Y - 12 + drop_offset(f->carrot_drop), 28);
    else {
        const int radius = BALL_HALF_WIDTH + f->ball_squash;
        include_rect(area, f->ball_x - radius, BALL_Y - BALL_HALF_HEIGHT + drop_offset(f->ball_drop), 2 * radius + 1);
    }
}

static int16_t pat_brow_x(const PetFrame *f) {
    return f->x + f->direction * ((int)rabbit_brow_x[f->sprite] - RABBIT_ANCHOR_X);
}

static int16_t pat_top(const PetFrame *f) {
    return f->y - RABBIT_ANCHOR_Y + rabbit_brow_y[f->sprite] - HEAD_PAT_ANCHOR_Y;
}

static void include_pat(DirtyArea *area, const PetFrame *f) {
    if (!f->patting) return;
    const int left = pat_brow_x(f) - (f->direction > 0 ? HEAD_PAT_ANCHOR_X : HEAD_PAT_WIDTH - HEAD_PAT_ANCHOR_X);
    include_rect(area, left, pat_top(f), HEAD_PAT_WIDTH);
}

static void begin_frame(uint32_t now) {
    const uint32_t elapsed = now - action_since;
    DirtyArea area = {(x < last_x ? x : last_x) - DIRTY_MARGIN, DIRTY_TOP,
                      (x > last_x ? x : last_x) + DIRTY_MARGIN};
    const uint8_t scene = pet_care_get()->scene;
    const uint8_t using = toy_phase == TOY_USING ? active_toy->id : 0;
    const bool lamp = scene == PET_NURSERY && pet_care_get()->pendant_lamp;
    PetFrame next = {
        .bottom = DIRTY_BOTTOM, .x = x, .y = action == PET_BINKY ? y - dance_lift(elapsed) : y,
        .hutch_x = pet_care_get()->hutch_x, .hutch_y = pet_care_get()->hutch_y,
        .table_x = pet_care_get()->table_x, .table_y = pet_care_get()->table_y,
        .lamp_x = pet_care_get()->lamp_x, .lamp_y = pet_care_get()->lamp_y, .ball_x = pet_mode_ball_x(),
        .direction = direction, .sprite = sprite_frame(action_clip(elapsed), elapsed),
        .action = action, .elapsed = elapsed, .hour = hour, .minute = minute, .season = season,
        .scene = scene, .visible_toys = pet_care_get()->placed[scene], .using_toy = using,
        .carrot_drop = pet_mode_room_drop(scene, TOY_CARROT), .ball_drop = pet_mode_room_drop(scene, TOY_STRESS_BALL),
        .stock_notice = stock_notice, .bowl = action == PET_EAT && !fruit && !active_toy,
        .lamp_installed = lamp, .lamp_lit = lamp && pet_mode_lamp_is_lit()
    };
    if (using == TOY_STRESS_BALL) {
        if (elapsed < BALL_PUSH_MS) next.y += 3;
        else if (elapsed < BALL_HUG_AT) {
            next.sprite = sprite_frame(RABBIT_BALL_REACH, elapsed - BALL_PUSH_MS);
            next.ball_squash = elapsed >= BALL_HUG_AT - 125;
        } else if (elapsed < BALL_RELEASE_AT) {
            next.sprite = sprite_frame(RABBIT_BALL_HUG, elapsed - BALL_HUG_AT);
            next.ball_squash = 1;
        } else {
            const unsigned release_age = elapsed - BALL_RELEASE_AT;
            next.sprite = sprite_frame(RABBIT_BALL_RELEASE, release_age);
            next.ball_squash = release_age < BALL_LIFT_OFF_MS;
        }
    }
    uint16_t remaining = head_pat_remaining(now);
    if (remaining) {
        next.patting = true;
        /* Both mirrored poses keep the stroke moving along the same screen axis. */
        if (head_pat_kind) next.pat_kind = next.direction > 0 ? 1 : 2;
        if (action != PET_SLEEP && using != TOY_STRESS_BALL) next.sprite = sprite_frame(RABBIT_IDLE, 0);
        next.pat_phase = pet_mode_pat_phase();
        if (head_pat_contact[next.pat_phase]) next.sprite = head_pat_touch_pose[next.sprite];
    }
    const int min_y = next.y < frame.y ? next.y : frame.y;
    const int max_y = y > frame.y ? y : frame.y;
    if (using == TOY_STRESS_BALL && elapsed < BALL_PUSH_MS &&
        frame.using_toy == TOY_STRESS_BALL && frame.elapsed < BALL_PUSH_MS) {
        /* During a push, only the rabbit and changing props need repainting. */
        area.top = min_y - RABBIT_ANCHOR_Y;
        area.left += DIRTY_MARGIN - RABBIT_ANCHOR_X;
        area.right -= DIRTY_MARGIN - (RABBIT_WIDTH - RABBIT_ANCHOR_X);
    } else if (min_y < GROUND) area.top -= GROUND - min_y;
    if (max_y > GROUND) next.bottom += max_y - GROUND;
    if (next.bottom > LCD_HEIGHT) next.bottom = LCD_HEIGHT;
    include_pat(&area, &frame);
    include_pat(&area, &next);
    const uint8_t changed_toys = next.visible_toys ^ frame.visible_toys;
    if ((changed_toys & TOY_CARROT) || next.carrot_drop != frame.carrot_drop) {
        include_toy(&area, &frame, TOY_CARROT);
        include_toy(&area, &next, TOY_CARROT);
    }
    if ((changed_toys & TOY_STRESS_BALL) || next.ball_drop != frame.ball_drop || next.ball_x != frame.ball_x ||
        next.ball_squash != frame.ball_squash) {
        include_toy(&area, &frame, TOY_STRESS_BALL);
        include_toy(&area, &next, TOY_STRESS_BALL);
    }
    next.food_count = pet_mode_foods(next.foods);
    for (unsigned i = 0; i < next.food_count || i < frame.food_count; i++) {
        const PetFloorFood *old = frame.foods + i, *fresh = next.foods + i;
        /* Stationary items are repainted automatically wherever the rabbit walks. */
        if (i < next.food_count && i < frame.food_count &&
            old->id == fresh->id && old->x == fresh->x && old->y == fresh->y) continue;
        if (i < next.food_count) include_rect(&area, fresh->x - FRUIT_RADIUS, fresh->y - FRUIT_RADIUS, 2 * FRUIT_RADIUS);
        if (i < frame.food_count) include_rect(&area, old->x - FRUIT_RADIUS, old->y - FRUIT_RADIUS, 2 * FRUIT_RADIUS);
    }
    if (frame.stock_notice != next.stock_notice)
        include_rect(&area, STOCK_NOTICE_X, STOCK_NOTICE_Y, STOCK_NOTICE_WIDTH);
    if (!redraw_scene) {
        update_floor_shadows(&next);
        if (memcmp(&frame.rabbit_shadow, &next.rabbit_shadow, sizeof(FloorShadow)) != 0) {
            include_shadow(&area, &next, &frame.rabbit_shadow);
            include_shadow(&area, &next, &next.rabbit_shadow);
        }
        if (memcmp(&frame.ball_shadow, &next.ball_shadow, sizeof(FloorShadow)) != 0) {
            include_shadow(&area, &next, &frame.ball_shadow);
            include_shadow(&area, &next, &next.ball_shadow);
        }
    }
    next.left = area.left > 0 ? area.left : 0;
    next.right = area.right < LCD_WIDTH ? area.right : LCD_WIDTH;
    next.row = area.top > 0 ? area.top : 0;
    frame = next;
    if (redraw_scene) {
        update_palette();
        update_floor_shadows(&frame);
        frame.left = frame.row = 0;
        frame.right = LCD_WIDTH;
        frame.bottom = LCD_HEIGHT;
        redraw_scene = false;
    }
    last_x = x;
    last_frame = now;
}

static void paint_span(uint8_t *line, int16_t left, int16_t right, uint16_t color) {
    if (left < frame.left) left = frame.left;
    if (right > frame.right) right = frame.right;
    for (int16_t column = left; column < right; column++) {
        uint16_t offset = (column - frame.left) * 2;
        line[offset] = color >> 8;
        line[offset + 1] = color;
    }
}

static void tint_span(uint8_t *line, int16_t left, int16_t right, uint16_t color) {
    if (left < frame.left) left = frame.left;
    if (right > frame.right) right = frame.right;
    for (int16_t column = left; column < right; column++) {
        uint8_t *pixel = line + (column - frame.left) * 2;
        const uint16_t shade = blend(((uint16_t)pixel[0] << 8) | pixel[1], color, 1, 5);
        pixel[0] = shade >> 8;
        pixel[1] = (uint8_t)shade;
    }
}

static void paint_rect(uint8_t *line, uint16_t row, int16_t left, int16_t top,
                       uint8_t width, uint8_t height, uint16_t color) {
    if (row >= top && row < top + height) paint_span(line, left, left + width, color);
}

static void paint_rabbit(uint8_t *line, uint16_t row) {
    const int16_t sprite_y = row - frame.y + RABBIT_ANCHOR_Y;
    if (sprite_y < 0 || sprite_y >= RABBIT_HEIGHT) return;
    const uint16_t row_index = frame.sprite * RABBIT_HEIGHT + sprite_y;
    uint8_t offset = 0;
    for (uint16_t run = rabbit_rows[row_index]; offset < RABBIT_WIDTH; run++) {
        const uint8_t count = rabbit_runs[run * 2];
        const uint8_t color = rabbit_runs[run * 2 + 1];
        if (color) {
            const int16_t left = frame.direction > 0 ? frame.x - RABBIT_ANCHOR_X + offset :
                                 frame.x + RABBIT_ANCHOR_X - offset - count;
            paint_span(line, left, left + count, pet_palette[color]);
        }
        offset += count;
    }
}

static void paint_head_pat(uint8_t *line, uint16_t row) {
    if (!frame.patting) return;
    const int local = (int)row - pat_top(&frame);
    if (local < 0 || local >= HEAD_PAT_HEIGHT) return;
    const unsigned index = (frame.pat_kind * HEAD_PAT_FRAMES + frame.pat_phase) * HEAD_PAT_HEIGHT + local;
    const int brow = pat_brow_x(&frame);
    int offset = -HEAD_PAT_ANCHOR_X;
    for (uint16_t run = head_pat_rows[index]; run < head_pat_rows[index + 1]; run++) {
        uint8_t count = head_pat_runs[run * 2], color = head_pat_runs[run * 2 + 1];
        int left = frame.direction > 0 ? brow + offset : brow - offset - count;
        if (color) paint_span(line, left, left + count, pet_palette[color]);
        offset += count;
    }
}

static void paint_hutch(uint8_t *line, uint16_t row) {
    const int local = (int)row - frame.hutch_y + 69;
    if (local < 0 || local >= 74) return;
    int col = frame.hutch_x - 41;
    for (uint16_t run = hutch_rows[local]; run < hutch_rows[local + 1]; run++) {
        const int end = col + hutch_runs[run * 2];
        uint8_t color = hutch_runs[run * 2 + 1];
        if (color) paint_span(line, col, end, nursery_palette[color]);
        col = end;
    }
}

static void paint_carrot(uint8_t *line, uint16_t row) {
    static const char shape[][11] = {
        "......g.g.", "......gg.g", "....xxggg.", "...xhhfx..", "..xhffffx.",
        ".xfffffx..", ".xfffx....", "xfffx.....", "xxx......."
    };
    static const uint8_t nudge_x[] = {0,2,4,2}, lift[] = {0,3,2,0};
    const unsigned phase = frame.using_toy == TOY_CARROT ? frame.elapsed / 120 % 4 : 0;
    const int top = CARROT_Y - 8 - lift[phase] + drop_offset(frame.carrot_drop);
    const int left = CARROT_X - 9 + nudge_x[phase];
    if ((int)row < top || (int)row >= top + 18) return;
    const char *art = shape[((int)row - top) / 2];
    for (int i = 0; i < 10; i++) {
        uint16_t color;
        switch (art[i]) {
            case 'g': color = HEX565(0x60996c); break;
            case 'h': color = HEX565(0xffcc80); break;
            case 'f': color = HEX565(0xf29a57); break;
            case 'x': color = HEX565(0xa7654a); break;
            default: continue;
        }
        paint_span(line, left + i*2, left + i*2 + 2, color);
    }
}

static void paint_fruit(uint8_t *line, uint16_t row, const PetFloorFood *food) {
    const int16_t local_y = (int16_t)row - food->y + FRUIT_RADIUS;
    if (local_y < 0 || local_y >= FRUIT_RADIUS * 2) return;
    const uint8_t fruit_index = food->id - 1;
    const char *shape = fruit_art[fruit_index].rows[local_y / 2];
    for (uint8_t column = 0; column < 9; column++) {
        uint16_t color;
        switch (shape[column]) {
            case 'x': color = HEX565(0x3f2b40); break;
            case 'f': color = fruit_art[fruit_index].body; break;
            case 'h': color = fruit_art[fruit_index].light; break;
            case 'g': color = HEX565(0x76a94e); break;
            default: continue;
        }
        const int16_t left = food->x - FRUIT_RADIUS + column * 2;
        paint_span(line, left, left + 2, color);
    }
}

/* Q8 sine samples at one phase per pixel along the ball's 80-pixel circumference. */
static const int16_t ball_roll_sine[] = {
    0, 20, 40, 60, 79, 98, 116, 134, 150, 166, 181, 195, 207, 218, 228, 237,
    243, 249, 253, 255, 256, 255, 253, 249, 243, 237, 228, 218, 207, 195, 181, 166,
    150, 134, 116, 98, 79, 60, 40, 20, 0, -20, -40, -60, -79, -98, -116, -134,
    -150, -166, -181, -195, -207, -218, -228, -237, -243, -249, -253, -255, -256, -255, -253, -249,
    -243, -237, -228, -218, -207, -195, -181, -166, -150, -134, -116, -98, -79, -60, -40, -20
};

static void paint_stress_ball(uint8_t *line, uint16_t row) {
    static const uint16_t fur[] = {
        HEX565(0x65432f), HEX565(0x755039), HEX565(0x865c42), HEX565(0x95694c),
        HEX565(0xa57455), HEX565(0xb17f5e), HEX565(0xbe8b68), HEX565(0xc99874),
        HEX565(0xd2a47f), HEX565(0xd9ad88), HEX565(0xe2b796), HEX565(0xe9c3a0)
    };
    if (frame.ball_drop == 100 && (row == BALL_Y + BALL_HALF_HEIGHT || row == BALL_Y + BALL_HALF_HEIGHT + 1)) {
        const int radius = row == BALL_Y + BALL_HALF_HEIGHT ? 12 : 9;
        tint_span(line, frame.ball_x - radius, frame.ball_x + radius, HEX565(0x604332));
    }
    const int rx = BALL_HALF_WIDTH + frame.ball_squash, ry = BALL_HALF_HEIGHT - frame.ball_squash;
    const int dy = (int)row - BALL_Y - frame.ball_squash - drop_offset(frame.ball_drop);
    if (abs(dy) > ry) return;
    const int radius_product = rx * ry;
    const int edge = radius_product * radius_product;
    const int phases = sizeof(ball_roll_sine) / sizeof(ball_roll_sine[0]);
    const int phase = (((int)frame.ball_x - BALL_HOME_X) % phases + phases) % phases;
    const int sin = ball_roll_sine[phase], cos = ball_roll_sine[(phase + phases / 4) % phases];
    const int scale = radius_product * 256;
    /* Offset the texture origin so rounding uses nonnegative numerators. */
    const int bias = 12 * scale + scale / 2;
    const int sy = dy * rx;
    const int local_row = dy + ry;
    for (int dx = -rx; dx <= rx; dx++) {
        const int sx = dx * ry;
        const int distance = sx * sx + sy * sy;
        const int column = dx + rx;
        const int edge_variation = 63 + (column * 11 + local_row * 17 + column * local_row * 5) % 5;
        if (distance * 64 > edge * edge_variation) continue;

        const int u = (12 * (cos * sx + sin * sy) + bias) / scale - 12;
        const int v = (12 * (cos * sy - sin * sx) + bias) / scale - 12;
        const int strand_row = (v + 12) >> 1;
        const uint32_t fiber = (uint32_t)((u + 12 + strand_row) * 193) ^ (strand_row * 389);
        const int nap = (int)((fiber ^ (fiber >> 4) ^ (fiber >> 7)) & 7) - 3;
        const int depth = 30 * (edge - distance) / edge;
        int light = 24 + depth - dx * 2 - dy * 2 + nap * 2;
        const int seam = (v + 2) * (v + 2) / 36 - 4;
        if (abs(v) <= 9) {
            if (u == seam) light -= (v + 12) % 4 ? 13 : 8;
            else if (u == seam - 1) light += 3;
        }
        int shade = light / 6;
        const int last_shade = sizeof(fur) / sizeof(fur[0]) - 1;
        if (shade < 0) shade = 0;
        if (shade > last_shade) shade = last_shade;
        paint_span(line, frame.ball_x + dx, frame.ball_x + dx + 1, fur[shade]);
    }
}

static uint16_t sky_color(uint16_t row) {
    return scene_palette[row < 23 ? 2 : row < 44 ? 3 : row < 66 ? 1 : 4];
}

static void paint_sky(uint8_t *line, uint16_t row) {
    const bool daylight = frame.hour >= 6 && frame.hour <= 18;
    int16_t body_x = 236, body_y = 43;
    uint8_t radius = 11;
    if (daylight) {
        const uint8_t progress = frame.hour - 6;
        body_x = 37 + 20 * progress;
        body_y = 63 - (unsigned)progress * (12 - progress);
        radius = 15;
    }
    const int16_t dy = (int16_t)row - body_y;
    if (dy >= -(int16_t)radius && dy <= radius) {
        int16_t half = radius;
        while (half * half + dy * dy > radius * radius) half--;
        const uint16_t color = daylight ? HEX565(0xffe7b1) : HEX565(0xf4e6d1);
        paint_span(line, body_x - half, body_x + half + 1, color);
        const int16_t cut_y = dy + 3;
        if (!daylight && cut_y >= -10 && cut_y <= 10) {
            int16_t cut_half = 10;
            while (cut_half * cut_half + cut_y * cut_y > 100) cut_half--;
            const int16_t cut_left = body_x + 6 - cut_half;
            const int16_t left = cut_left > body_x - half ? cut_left : body_x - half;
            const int16_t cut_right = body_x + 6 + cut_half;
            const int16_t right = cut_right < body_x + half ? cut_right : body_x + half;
            paint_span(line, left, right + 1, sky_color(row));
        }
    }
    if (!daylight && row >= 28 && row <= 66) {
        static const uint16_t stars[][2] = {{27, 47}, {51, 32}, {85, 49}, {128, 35},
                                           {162, 65}, {184, 46}, {266, 60}, {292, 35}};
        for (uint8_t i = 0; i < sizeof(stars) / sizeof(stars[0]); i++) {
            paint_rect(line, row, stars[i][0], stars[i][1], 2, 2, HEX565(0xedddc8));
        }
    }
}

static void paint_stock_notice(uint8_t *line, uint16_t row) {
    if (!frame.stock_notice || row < STOCK_NOTICE_Y || row >= STOCK_NOTICE_Y + STOCK_NOTICE_HEIGHT) return;

    const uint16_t background = HEX565(0x512d39);
    const uint16_t foreground = HEX565(0xffdfa7);
    const uint8_t offset = row - STOCK_NOTICE_Y;
    const PetFloorFood icon = {.x = STOCK_NOTICE_X + 15, .y = STOCK_NOTICE_Y + 12, .id = frame.stock_notice};
    paint_rect(line, row, STOCK_NOTICE_X, STOCK_NOTICE_Y, STOCK_NOTICE_WIDTH, STOCK_NOTICE_HEIGHT, background);
    paint_fruit(line, row, &icon);
    if (offset >= 8 && offset < 16) {
        const uint8_t diagonal = offset - 8;
        paint_span(line, STOCK_NOTICE_X + 28 + diagonal, STOCK_NOTICE_X + 30 + diagonal, foreground);
        paint_span(line, STOCK_NOTICE_X + 35 - diagonal, STOCK_NOTICE_X + 37 - diagonal, foreground);
    }
    paint_rect(line, row, STOCK_NOTICE_X + 41, STOCK_NOTICE_Y + 6, 8, 12, foreground);
    paint_rect(line, row, STOCK_NOTICE_X + 43, STOCK_NOTICE_Y + 8, 4, 8, background);
}

static void paint_controls(uint8_t *line, uint16_t row) {
    if (row < 8 || row >= 27) return;
    const uint16_t ink = HEX565(0x3b314b);
    paint_rect(line, row, 8, 8, 49, 19, ink);
    paint_rect(line, row, 285, 8, 27, 19, ink);

    if (row >= 12 && row < 22) {
        const uint8_t digit_row = (row - 12) / 2;
        const uint8_t hour_digits[] = {frame.hour / 10, frame.hour % 10, frame.minute / 10, frame.minute % 10};
        const uint8_t lefts[] = {15, 23, 35, 43};
        const uint16_t time_color = HEX565(0xffe8c6);
        for (uint8_t index = 0; index < 4; index++) {
            for (uint8_t column = 0; column < 3; column++) {
                if ((digits[hour_digits[index]] >> (14 - digit_row * 3 - column)) & 1) {
                    const uint8_t left = lefts[index] + 2 * column;
                    paint_span(line, left, left + 2, time_color);
                }
            }
        }
        paint_rect(line, row, 31, 14, 2, 2, time_color);
        paint_rect(line, row, 31, 18, 2, 2, time_color);
    }

    if (row >= 10 && row < 24) {
        static const uint16_t icon_colors[] = {
            HEX565(0xf5aec6), HEX565(0xffdb85), HEX565(0xf7ab6f), HEX565(0xdbf1ff)
        };
        const char *icon = season_icons[frame.season][(row - 10) / 2];
        for (uint8_t column = 0; column < 7; column++) {
            if (icon[column] == 'x') paint_span(line, 292 + column * 2, 294 + column * 2,
                                               icon_colors[frame.season]);
        }
    }
}

// Called only for visible stretches of sky; the mullions, clouds, trees and curtains occlude the disc.
static void paint_window_sky(uint8_t *line, int row, int left, int right) {
    if (window_night) {
        for (unsigned i = 0; i < sizeof(window_stars); i += 2) {
            int x0 = window_stars[i];
            if (row != window_stars[i+1] || x0 + 2 <= left || x0 >= right) continue;
            paint_span(line, x0 < left ? left : x0, x0+2 > right ? right : x0+2, HEX565(0xfff0c6));
        }
    }
    int dy = row - window_cy;
    if (dy < -8 || dy > 8) return;
    int x0 = window_cx - 8 < left ? left : window_cx - 8;
    for (int x = x0; x < right && x <= window_cx + 8; x++) {
        int dx = x - window_cx, d = dx * dx + dy * dy;
        if (d > (window_night ? 42 : 64) || (window_night && (dx-3)*(dx-3)+(dy+2)*(dy+2) <= 30)) continue;
        uint16_t c = window_night ? HEX565(0xffebc1) : d <= 40 ? HEX565(0xfff1bf) : HEX565(0xffd68e);
        paint_span(line, x, x+1, c);
    }
}

static void paint_pendant_lamp(uint8_t *line, uint16_t row) {
    if (row < frame.lamp_y || row >= frame.lamp_y + 33) return;
    const int dx = frame.lamp_x - 222, dy = frame.lamp_y;
    paint_rect(line, row, 217 + dx, 0 + dy, 10, 3, HEX565(0x86654c));
    paint_rect(line, row, 221 + dx, 3 + dy, 2, 13, HEX565(0x86654c));
    paint_rect(line, row, 217 + dx, 15 + dy, 10, 4, HEX565(0x9e6942));
    paint_rect(line, row, 213 + dx, 19 + dy, 18, 5, HEX565(0xb98650));
    paint_rect(line, row, 209 + dx, 24 + dy, 26, 4, HEX565(0xbb8c54));
    paint_rect(line, row, 209 + dx, 28 + dy, 26, 2, HEX565(0x825737));
    paint_rect(line, row, 216 + dx, 28 + dy, 12, 5, frame.lamp_lit ? HEX565(0xffedaa) : HEX565(0xccae83));
}

static void paint_table(uint8_t *line, uint16_t row) {
    const int local = (int)row - frame.table_y + 50;
    if (local < 0 || local >= 61) return;
    int col = frame.table_x - 91;
    for (uint16_t run = table_rows[local]; run < table_rows[local + 1]; run++) {
        const int end = col + table_runs[run * 2];
        const uint8_t color = table_runs[run * 2 + 1];
        if (color) paint_span(line, col, end, nursery_palette[color]);
        col = end;
    }
}

static void light_span(uint8_t *pixel, unsigned count, const LightTint *tint) {
    const unsigned keep = tint->keep, red = tint->red + 128, green = tint->green + 128, blue = tint->blue + 128;
    for (; count; count--, pixel += 2) {
        const uint16_t color = (uint16_t)pixel[0] << 8 | pixel[1];
        const unsigned r = ((color >> 11) * keep + red) >> 8;
        const unsigned g = (((color >> 5) & 63) * keep + green) >> 8;
        const unsigned b = ((color & 31) * keep + blue) >> 8;
        const uint16_t lit = (r << 11) | (g << 5) | b;
        pixel[0] = lit >> 8;
        pixel[1] = (uint8_t)lit;
    }
}

static void paint_floor_shadow(uint8_t *line, uint16_t row, const FloorShadow *shadow) {
    static const uint8_t profile[] = {4, 6, 8, 8, 7, 6, 4, 2};
    if (row < SHADOW_TOP || row >= SHADOW_TOP + shadow->rows) return;
    const unsigned age = row - SHADOW_TOP;
    const int center = shadow->x + shadow->length * (int)age / (shadow->rows - 1);
    const int width = (shadow->radius * profile[age * 8 / shadow->rows] + 7) / 8;
    const unsigned strength = shadow->strength - shadow->strength * age / (2 * shadow->rows);
    for (int rim = 2; rim >= 0; rim -= 2) {
        int left = center - width - rim, right = center + width + rim + 1;
        if (left < frame.left) left = frame.left;
        if (right > frame.right) right = frame.right;
        if (right > left) light_span(line + (left - frame.left) * 2, right - left,
                                    &shadow_tints[rim ? strength / 3 : strength * 2 / 3]);
    }
}

static void paint_nursery_lighting(uint8_t *line, uint16_t row) {
    int window_left = 0, window_right = 0;
    if (row >= 17 && row < 71 && (row < 44 || row > 46)) {
        const int curtain = row < 49 ? 20 - (row - 12) / 3 : 8 + (row - 49) / 4;
        window_left = 83 + curtain > 96 ? 83 + curtain : 96;
        window_right = 196 - curtain < 184 ? 196 - curtain : 184;
    }
    const uint8_t *levels = nursery_levels[row / LIGHT_STEP];
    for (unsigned x = frame.left; x < (unsigned)frame.right;) {
        const unsigned cell = x / LIGHT_STEP;
        const unsigned cell_end = (cell + 1) * LIGHT_STEP;
        const unsigned end = cell_end < (unsigned)frame.right ? cell_end : (unsigned)frame.right;
        const LightTint *tint = &nursery_tints[levels[cell]];
        if (x >= (unsigned)window_right || end <= (unsigned)window_left) {
            light_span(line, end - x, tint);
            line += 2 * (end - x);
            x = end;
        } else {
            for (; x < end; x++, line += 2) {
                const bool outside = x >= (unsigned)window_left && x < (unsigned)window_right && (x < 137 || x > 141);
                light_span(line, 1, outside ? &nursery_tints[0] : tint);
            }
        }
    }
}

static void paint_row(uint8_t *line, uint16_t row) {
    const bool nursery = frame.scene == PET_NURSERY;
    const uint16_t *rows = nursery ? nursery_rows : garden_rows;
    const uint8_t *runs = nursery ? nursery_runs : garden_runs;
    uint16_t x_pos = 0;
    for (uint16_t run = rows[row]; run < rows[row + 1]; run++) {
        const uint16_t end = x_pos + runs[run * 2];
        const uint8_t color = runs[run * 2 + 1];
        paint_span(line, x_pos, end, nursery ? nursery_palette[color] :
                                     color == 5 ? sky_color(row) : scene_palette[color]);
        if (nursery && (color == window_materials[0] || color == window_materials[1]))
            paint_window_sky(line, row, x_pos, end);
        x_pos = end;
    }
    if (!nursery) paint_sky(line, row);
    if (nursery) {
        paint_floor_shadow(line, row, &frame.rabbit_shadow);
        paint_floor_shadow(line, row, &frame.ball_shadow);
        paint_table(line, row);
    }

    if (nursery) {
        int shadow_y = frame.action == PET_BINKY ? GROUND : frame.y;
        if ((!frame.using_toy || is_room_toy(frame.using_toy)) && row >= shadow_y - 1 && row <= shadow_y + 2) {
            static const uint8_t radii[] = {14, 19, 18, 12};
            const int radius = radii[row - shadow_y + 1];
            tint_span(line, frame.x - radius, frame.x + radius, HEX565(0x826c6b));
        }
    } else {
        const uint16_t shadow = blend(scene_palette[15], scene_palette[18], 2, 3);
        paint_rect(line, row, frame.x - 23, 138, 46, 3, shadow);
        paint_rect(line, row, frame.x - 18, 141, 36, 1, shadow);
    }
    if (frame.bowl) {
        const int16_t bowl = frame.x + frame.direction * 29 - 6;
        paint_rect(line, row, bowl, 134, 12, 5, RGB565(91, 69, 81));
        paint_rect(line, row, bowl + 1, 135, 10, 3, RGB565(246, 184, 134));
        paint_rect(line, row, bowl + 5, 132, 4, 2, RGB565(104, 68, 75));
    }
    if (nursery) paint_hutch(line, row);
    if (frame.visible_toys & TOY_CARROT) paint_carrot(line, row);
    if (frame.visible_toys & TOY_STRESS_BALL) paint_stress_ball(line, row);
    for (unsigned i = 0; i < frame.food_count; i++) {
        if (frame.foods[i].stage != FOOD_EATING) paint_fruit(line, row, &frame.foods[i]);
    }
    paint_rabbit(line, row);
    if (frame.using_toy == TOY_RABBIT_HUTCH) {
        paint_rect(line, row, frame.hutch_x - 20, frame.hutch_y - 6, 40, 2, HEX565(0xf8c3ae));
        paint_rect(line, row, frame.hutch_x - 20, frame.hutch_y - 4, 40, 2, HEX565(0xc38277));
    }
    if (frame.food_count && frame.foods[0].stage == FOOD_EATING) {
        PetFloorFood bite = frame.foods[0];
        unsigned first = rabbit_clips[RABBIT_EAT].first;
        if (frame.sprite >= first && frame.sprite < first + sizeof(bite_mouth_x)) {
            unsigned pose = frame.sprite - first;
            bite.x = frame.x + frame.direction * (bite_mouth_x[pose] - RABBIT_ANCHOR_X + 6);
            bite.y = frame.y + bite_mouth_y[pose] - RABBIT_ANCHOR_Y - 1;
        }
        paint_fruit(line, row, &bite);
    }
    if (nursery) paint_nursery_lighting(line, row);
    if (frame.lamp_installed) paint_pendant_lamp(line, row);

    const uint16_t accent = RGB565(255, 243, 201);
    if (frame.action == PET_SLEEP) {
        const int16_t sign_x = frame.x + frame.direction * 25;
        const int16_t top = frame.y - 40 - (int16_t)(frame.elapsed % 1500 / 140);
        paint_rect(line, row, sign_x, top, 6, 2, accent);
        paint_rect(line, row, sign_x + 2, top + 2, 2, 2, accent);
        paint_rect(line, row, sign_x, top + 4, 6, 2, accent);
    } else if (frame.action == PET_EAT || (frame.action == PET_FALL && frame.elapsed < 360)) {
        const int16_t star_x = frame.x + frame.direction * 23;
        const int16_t top = (frame.action == PET_FALL ? 82 : 103) - frame.elapsed / 90 % 5;
        paint_rect(line, row, star_x + 2, top, 2, 8, accent);
        paint_rect(line, row, star_x - 1, top + 3, 8, 2, accent);
    }
    paint_head_pat(line, row);
    paint_controls(line, row);
    paint_stock_notice(line, row);
}

static void draw_slice(void) {
    const uint16_t first_row = frame.row;
    const uint16_t width = frame.right - frame.left;
    for (; frame.row < frame.bottom && frame.row - first_row < SLICE_ROWS; frame.row++) {
        paint_row(pixels + (frame.row - first_row) * width * 2, frame.row);
    }
    lcd_show_pic_index(frame.left, first_row, width, frame.row - first_row, pixels, 0);
    if (frame.row == frame.bottom) frames++;
}

void pet_mode_poll(void) {
    const uint32_t now = HAL_GetTick();
    if (pet_care_get()->follow_time && now - clock_anchor >= 60000u) {
        const uint32_t elapsed_minutes = (now - clock_anchor) / 60000u;
        clock_anchor += elapsed_minutes * 60000u;
        const uint16_t current_minute = hour * 60u + minute;
        const uint16_t next_boundary = hour < 6 ? 360 : hour < 19 ? 1140 : 1800;
        set_time((current_minute + elapsed_minutes) % 1440u, SOURCE_AUTOMATIC);
        if (elapsed_minutes >= (uint32_t)(next_boundary - current_minute)) set_lamp_light(nursery_night());
    }
    if (stock_notice && now - stock_notice_at >= STOCK_NOTICE_MS) stock_notice = 0;
    if (head_pat_active && !head_pat_remaining(now)) head_pat_active = false;
    /* A pet-origin hold stays undecided until release so a late turn still strokes the rabbit. */
    if (encoder_down && !encoder_claimed && !encoder_cancelled && !encoder_toggled && !encoder_rotated &&
        now - encoder_since >= ENCODER_HOLD_MS) {
        encoder_toggled = true;
        set_mode(!active, SOURCE_PHYSICAL, now);
    }
    if (!active) {
        pet_care_save(); /* Retry any interrupted write without advancing the pet's clock. */
        return;
    }
    const uint32_t step_ms = now - last_motion;
    last_motion = now;
    unsigned exertion = 0;
    if (!head_pat_remaining(now)) {
        if (action == PET_WALK || action == PET_FETCH) exertion = 1;
        if (action == PET_RUN || action == PET_FLEE || action == PET_JUMP || action == PET_BINKY) exertion = 2;
    }
    pet_care_tick(step_ms, action == PET_SLEEP && bedtime, exertion, unattended(now));
    settle_drops(now);
    if (head_pat_remaining(now)) action_since += step_ms;
    else update_action(now, step_ms > 60 ? 60 : step_ms);
    const bool pushing_ball = active_toy && active_toy->id == TOY_STRESS_BALL &&
        toy_phase == TOY_USING && now - action_since < BALL_PUSH_MS;
    const uint32_t frame_interval = pushing_ball ? BALL_PUSH_FRAME_MS : FRAME_MS;
    if (frame.row == frame.bottom && (redraw_scene || now - last_frame >= frame_interval)) begin_frame(now);
    if (frame.row < frame.bottom) draw_slice();
}
