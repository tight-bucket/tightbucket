<?php
/**
 * Uninstall: remove everything the plugin stored.
 *
 * @package tightbucket-leak-monitor
 */

if ( ! defined( 'WP_UNINSTALL_PLUGIN' ) ) {
	exit;
}
delete_option( 'tblm_settings' );
delete_option( 'tblm_last_result' );
wp_clear_scheduled_hook( 'tblm_weekly' );
