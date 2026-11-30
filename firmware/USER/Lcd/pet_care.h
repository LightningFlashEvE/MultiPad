#ifndef MULTIPAD_PET_CARE_H
#define MULTIPAD_PET_CARE_H

#include <stdbool.h>
#include <stdint.h>

enum { PET_GARDEN, PET_NURSERY, PET_SCENE_COUNT };

enum { PET_KEY_COUNT = 8, ITEM_HUTCH = 9, ITEM_CARROT = 10, ITEM_STRESS_BALL = 11 };
enum { TOY_CARROT = 2, TOY_STRESS_BALL = 4 };
enum { ROOM_TOYS = TOY_CARROT | TOY_STRESS_BALL };
enum { PET_CARE_GRACE_MS = 300000, PET_UNATTENDED_DECAY_MS = 120000 };
enum { PET_SLEEP_RECOVERY_MS = 30000 };
enum { PET_UNATTENDED_ENERGY_DECAY_MS = 240000 };
/* The 81 x 74 sprite starts at (anchor_x - 41, anchor_y - 69). */
enum { HUTCH_X_MIN = 41, HUTCH_X_MAX = 280, HUTCH_Y_MIN = 69, HUTCH_Y_MAX = 167 };
enum { PET_SNACKS = 8, PET_MAX_STOCK = 99, PET_MAX_COINS = 9999, PET_SNACK_PRICE = 10, PET_SNACK_PACK = 5 };
enum { PET_TABLE = 0, PET_LAMP = 1 };
enum { PET_OWN_CARROT = 1, PET_OWN_HUTCH = 2, PET_OWN_TABLE = 4, PET_OWN_LAMP = 8, PET_STARTER_ITEMS = 15 };

typedef struct {
    uint8_t satiety, energy, mood, affection, scene;
    uint8_t bindings[PET_KEY_COUNT];
    bool follow_time, pendant_lamp, pet_mode_enabled;
    uint8_t placed[PET_SCENE_COUNT]; /* Bitmask of the room's portable toys. */
    uint16_t hutch_x;
    uint8_t hutch_y;
    uint16_t table_x, lamp_x, coins;
    uint8_t table_y, lamp_y, stock[PET_SNACKS], owned_items;
} PetCare;

void pet_care_init(uint16_t flash_id);
const PetCare *pet_care_get(void);
void pet_care_set_mode(bool enabled);
void pet_care_set_scene(uint8_t scene);
bool pet_care_set_stat(uint8_t index, uint8_t value);
void pet_care_adjust(int satiety, int energy, int mood, int affection);
void pet_care_eat_fruit(bool owner_fed);
void pet_care_bind(uint8_t key, uint8_t item);
void pet_care_set_toys(uint8_t scene, uint8_t toys);
bool pet_care_move_hutch(uint16_t x, uint16_t y);
bool pet_care_move_furniture(uint8_t item, uint16_t x, uint16_t y);
bool pet_care_buy_snacks(uint8_t item);
bool pet_care_take_snack(uint8_t item);
void pet_care_follow_clock(bool follow);
void pet_care_set_pendant_lamp(bool installed);
void pet_care_tick(uint32_t elapsed_ms, bool sleeping, unsigned exertion, bool unattended);
void pet_care_save(void);

#endif
