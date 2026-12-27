// Existing regression assertions run unchanged against their original fixtures.
// Runtime defaults to the new Care profile; care-dataset tests cover that separately.
process.env.SWAGAT_HOSPITAL_DATASET='legacy-test';
