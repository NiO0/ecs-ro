//! The player's inventory: item stacks under a weight limit, as in RO.

use bevy::prelude::*;

use super::item::ItemDef;
use crate::combat::Stats;

#[derive(Component, Debug, Default)]
pub struct Inventory {
    pub stacks: Vec<ItemStack>,
    /// Weight carried on top of what STR allows (Enlarge Weight Limit; see `skills::buffs`).
    pub extra_capacity: u32,
}

#[derive(Debug, Clone)]
pub struct ItemStack {
    pub item: Handle<ItemDef>,
    pub qty: u32,
}

/// RO pre-renewal carrying capacity.
pub fn max_weight(stats: &Stats) -> u32 {
    2000 + 30 * stats.str.max(0) as u32
}

impl Inventory {
    /// How much weight the character can carry: [`max_weight`] plus any skill's bonus.
    pub fn capacity(&self, stats: &Stats) -> u32 {
        max_weight(stats) + self.extra_capacity
    }

    /// Total weight of everything carried (items still loading count as weightless).
    pub fn weight(&self, items: &Assets<ItemDef>) -> u32 {
        self.stacks
            .iter()
            .map(|s| items.get(&s.item).map_or(0, |def| def.weight * s.qty))
            .sum()
    }

    /// Whether `qty` more of an item keeps the total within `capacity`.
    pub fn fits(&self, item: &Handle<ItemDef>, qty: u32, capacity: u32, items: &Assets<ItemDef>) -> bool {
        let extra = items.get(item).map_or(0, |def| def.weight * qty);
        self.weight(items) + extra <= capacity
    }

    /// How many of an item (its file) are in the bag.
    pub fn count_of(&self, path: &str) -> u32 {
        let same = |s: &&ItemStack| s.item.path().is_some_and(|p| p.path() == std::path::Path::new(path));
        self.stacks.iter().filter(same).map(|s| s.qty).sum()
    }

    /// Takes up to `qty` of an item out of the bag; how many there were to take.
    pub fn take(&mut self, item: &Handle<ItemDef>, qty: u32) -> u32 {
        let Some(at) = self.stacks.iter().position(|s| s.item == *item) else {
            return 0;
        };
        let taken = qty.min(self.stacks[at].qty);
        self.stacks[at].qty -= taken;
        if self.stacks[at].qty == 0 {
            self.stacks.remove(at);
        }
        taken
    }

    /// Adds `qty` of an item if the total stays within `capacity`; same items share a stack.
    pub fn try_add(
        &mut self,
        item: &Handle<ItemDef>,
        qty: u32,
        capacity: u32,
        items: &Assets<ItemDef>,
    ) -> Result<(), Overweight> {
        if !self.fits(item, qty, capacity, items) {
            return Err(Overweight);
        }
        match self.stacks.iter_mut().find(|s| s.item == *item) {
            Some(stack) => stack.qty += qty,
            None => self.stacks.push(ItemStack {
                item: item.clone(),
                qty,
            }),
        }
        Ok(())
    }
}

/// The item would take the inventory over its weight limit.
#[derive(Debug, PartialEq, Eq)]
pub struct Overweight;

#[cfg(test)]
mod tests {
    use super::*;

    fn count(inventory: &Inventory, item: &Handle<ItemDef>) -> u32 {
        inventory.stacks.iter().filter(|s| s.item == *item).map(|s| s.qty).sum()
    }

    fn item(items: &mut Assets<ItemDef>, name: &str, weight: u32) -> Handle<ItemDef> {
        items.add(ItemDef {
            name: name.into(),
            icon: Handle::default(),
            weight,
            description: String::new(),
            weapon: None,
        })
    }

    #[test]
    fn same_items_stack_and_weigh() {
        let mut items = Assets::<ItemDef>::default();
        let jellopy = item(&mut items, "Jellopy", 1);
        let apple = item(&mut items, "Apple", 20);
        let mut inventory = Inventory::default();
        inventory.try_add(&jellopy, 1, 100, &items).unwrap();
        inventory.try_add(&jellopy, 2, 100, &items).unwrap();
        inventory.try_add(&apple, 1, 100, &items).unwrap();
        assert_eq!(inventory.stacks.len(), 2);
        assert_eq!(count(&inventory, &jellopy), 3);
        assert_eq!(inventory.weight(&items), 23);
    }

    #[test]
    fn overweight_items_are_refused() {
        let mut items = Assets::<ItemDef>::default();
        let apple = item(&mut items, "Apple", 20);
        let mut inventory = Inventory::default();
        inventory.try_add(&apple, 2, 50, &items).unwrap();
        assert_eq!(inventory.try_add(&apple, 1, 50, &items), Err(Overweight));
        assert_eq!(count(&inventory, &apple), 2);
    }

    #[test]
    fn taking_leaves_the_rest() {
        let mut items = Assets::<ItemDef>::default();
        let jellopy = item(&mut items, "Jellopy", 1);
        let mut inventory = Inventory::default();
        inventory.try_add(&jellopy, 5, 100, &items).unwrap();
        assert_eq!(inventory.take(&jellopy, 3), 3);
        assert_eq!(count(&inventory, &jellopy), 2);
        assert_eq!(inventory.take(&jellopy, 3), 2, "no more than there are");
        assert!(inventory.stacks.is_empty());
        assert_eq!(inventory.take(&jellopy, 1), 0);
    }

    #[test]
    fn strength_raises_capacity() {
        let stats = Stats {
            level: 1,
            str: 10,
            agi: 1,
            vit: 1,
            int: 1,
            dex: 1,
            luk: 1,
        };
        assert_eq!(max_weight(&stats), 2300);
    }
}
