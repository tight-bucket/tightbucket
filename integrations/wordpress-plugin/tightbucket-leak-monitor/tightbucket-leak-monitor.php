<?php
/**
 * Plugin Name:       TightBucket Leak Monitor
 * Plugin URI:        https://tightbucket.com/
 * Description:       Free website leak audit inside WordPress: mobile speed, forms, pricing, proof and email deliverability, with a weekly re-check and a dashboard widget.
 * Version:           1.0.0
 * Requires at least: 6.0
 * Requires PHP:      7.4
 * Author:            TightBucket
 * Author URI:        https://tightbucket.com/
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       tightbucket-leak-monitor
 *
 * External service: sends this site's public home URL to the TightBucket API to run an audit.
 * See readme.txt "External services" for what is sent, when, and the terms/privacy links.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

define( 'TBLM_VERSION', '1.0.0' );
if ( ! defined( 'TBLM_API' ) ) {
	define( 'TBLM_API', 'https://tightbucket.com' ); // overridable from wp-config.php (staging, self-hosted engine)
}
define( 'TBLM_OPT', 'tblm_settings' );
define( 'TBLM_LAST', 'tblm_last_result' );
define( 'TBLM_PAGE', 'tightbucket-leak-monitor' );
define( 'TBLM_ERR', 'tblm_last_error' );

/** Settings with defaults. */
function tblm_settings() {
	return wp_parse_args( get_option( TBLM_OPT, array() ), array( 'module' => 'saas', 'api_key' => '', 'weekly' => 1 ) );
}

/** Audit types (match the TightBucket modules). */
function tblm_modules() {
	return array(
		'ecom'   => __( 'Store Leak Audit (online store)', 'tightbucket-leak-monitor' ),
		'saas'   => __( 'SaaS Signup Leak Audit', 'tightbucket-leak-monitor' ),
		'sales'  => __( 'Pipeline Leak Audit (B2B sales)', 'tightbucket-leak-monitor' ),
		'agency' => __( 'Agency Proof Audit', 'tightbucket-leak-monitor' ),
	);
}

/** Bucket Score band: label + colour. */
function tblm_band( $score ) {
	$score = (int) $score;
	if ( $score >= 90 ) {
		return array( __( 'Watertight', 'tightbucket-leak-monitor' ), '#15803D' );
	}
	if ( $score >= 75 ) {
		return array( __( 'Tight', 'tightbucket-leak-monitor' ), '#0F766E' );
	}
	if ( $score >= 50 ) {
		return array( __( 'Leaky', 'tightbucket-leak-monitor' ), '#B45309' );
	}
	return array( __( 'Pouring out', 'tightbucket-leak-monitor' ), '#B91C1C' );
}

/** Run an audit of this site. An API key (paid plans) raises limits and adds history; nothing in the plugin is locked. */
function tblm_run_audit() {
	$s    = tblm_settings();
	$args = array(
		'timeout' => 60,
		'headers' => array(
			'content-type' => 'application/json',
			'user-agent'   => 'TightBucketLeakMonitor/' . TBLM_VERSION . '; ' . home_url( '/' ),
		),
		'body'    => wp_json_encode( array( 'url' => home_url( '/' ), 'module' => $s['module'] ) ),
	);
	if ( ! empty( $s['api_key'] ) ) {
		$args['headers']['x-api-key'] = $s['api_key'];
		$res                          = wp_remote_post( TBLM_API . '/api/v1/audits', $args );
	} else {
		$res = wp_remote_post( TBLM_API . '/api/audit', $args );
	}
	if ( is_wp_error( $res ) ) {
		update_option( TBLM_ERR, $res->get_error_message(), false );
		return $res;
	}
	$code = (int) wp_remote_retrieve_response_code( $res );
	$data = json_decode( wp_remote_retrieve_body( $res ), true );
	if ( ! empty( $s['api_key'] ) && ( 401 === $code || 403 === $code ) ) {
		// Say so plainly; otherwise a revoked/rotated key silently stops the weekly re-check.
		$err = new WP_Error( 'tblm_key', __( 'Your TightBucket API key was rejected. Paste your current key in Settings below, or clear it to use the free audit.', 'tightbucket-leak-monitor' ) );
		update_option( TBLM_ERR, $err->get_error_message(), false );
		return $err;
	}
	if ( $code >= 400 || ! is_array( $data ) || empty( $data['slug'] ) ) {
		$err = new WP_Error( 'tblm_api', is_array( $data ) && isset( $data['error'] ) && is_string( $data['error'] ) ? sanitize_text_field( $data['error'] ) : __( 'The audit could not be completed. Please try again later.', 'tightbucket-leak-monitor' ) );
		update_option( TBLM_ERR, $err->get_error_message(), false );
		return $err;
	}
	delete_option( TBLM_ERR );
	$prev               = get_option( TBLM_LAST );
	$data['checked_at'] = time();
	$data['prev_score'] = is_array( $prev ) && isset( $prev['score'] ) ? (int) $prev['score'] : null;
	update_option( TBLM_LAST, $data, false );
	return $data;
}

// ---- Admin page (Tools → TightBucket) ----
add_action(
	'admin_menu',
	function () {
		add_management_page( __( 'TightBucket Leak Monitor', 'tightbucket-leak-monitor' ), __( 'TightBucket', 'tightbucket-leak-monitor' ), 'manage_options', TBLM_PAGE, 'tblm_page' );
	}
);

add_filter(
	'plugin_action_links_' . plugin_basename( __FILE__ ),
	function ( $links ) {
		array_unshift( $links, '<a href="' . esc_url( admin_url( 'tools.php?page=' . TBLM_PAGE ) ) . '">' . esc_html__( 'Run audit', 'tightbucket-leak-monitor' ) . '</a>' );
		return $links;
	}
);

add_action(
	'admin_post_tblm_run',
	function () {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( esc_html__( 'You do not have permission to do that.', 'tightbucket-leak-monitor' ) );
		}
		check_admin_referer( 'tblm_run' );
		$r = tblm_run_audit();
		$q = is_wp_error( $r ) ? array( 'tblm_error' => rawurlencode( $r->get_error_message() ) ) : array( 'tblm_done' => 1 );
		wp_safe_redirect( add_query_arg( $q, admin_url( 'tools.php?page=' . TBLM_PAGE ) ) );
		exit;
	}
);

add_action(
	'admin_post_tblm_save',
	function () {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( esc_html__( 'You do not have permission to do that.', 'tightbucket-leak-monitor' ) );
		}
		check_admin_referer( 'tblm_save' );
		$module = isset( $_POST['module'] ) ? sanitize_key( wp_unslash( $_POST['module'] ) ) : 'saas';
		$key    = isset( $_POST['api_key'] ) ? trim( sanitize_text_field( wp_unslash( $_POST['api_key'] ) ) ) : '';
		$valid  = '' === $key || preg_match( '/^tb_\d+_[A-Za-z0-9_-]{24}$/', $key );
		update_option(
			TBLM_OPT,
			array(
				'module'  => array_key_exists( $module, tblm_modules() ) ? $module : 'saas',
				'api_key' => preg_match( '/^tb_\d+_[A-Za-z0-9_-]{24}$/', $key ) ? $key : '',
				'weekly'  => empty( $_POST['weekly'] ) ? 0 : 1,
			)
		);
		delete_option( TBLM_ERR ); // settings changed: let the next run report fresh
		$q = $valid ? array( 'tblm_saved' => 1 ) : array( 'tblm_error' => rawurlencode( __( 'That API key does not look right (it starts with tb_). Other settings were saved.', 'tightbucket-leak-monitor' ) ) );
		wp_safe_redirect( add_query_arg( $q, admin_url( 'tools.php?page=' . TBLM_PAGE ) ) );
		exit;
	}
);

/** Render the score card for the last result. */
function tblm_score_card( $last, $compact = false ) {
	list( $label, $color ) = tblm_band( $last['score'] );
	$delta                 = ( isset( $last['prev_score'] ) && null !== $last['prev_score'] ) ? (int) $last['score'] - (int) $last['prev_score'] : 0;
	echo '<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">';
	echo '<span style="font-size:' . ( $compact ? '30' : '44' ) . 'px;font-weight:800;line-height:1">' . (int) $last['score'] . '<span style="font-size:14px;color:#5B6778">/100</span></span>';
	echo '<span style="background:' . esc_attr( $color ) . ';color:#fff;border-radius:99px;padding:3px 10px;font-weight:700;font-size:12px">' . esc_html( $label ) . '</span>';
	if ( $delta ) {
		/* translators: %s: signed change in score, e.g. +5 */
		echo '<span style="color:' . ( $delta > 0 ? '#15803D' : '#B91C1C' ) . '">' . esc_html( sprintf( __( '%s since last check', 'tightbucket-leak-monitor' ), ( $delta > 0 ? '+' : '' ) . $delta ) ) . '</span>';
	}
	echo '</div>';
}

function tblm_page() {
	if ( ! current_user_can( 'manage_options' ) ) {
		return;
	}
	$s    = tblm_settings();
	$last = get_option( TBLM_LAST );
	echo '<div class="wrap"><h1>' . esc_html__( 'TightBucket Leak Monitor', 'tightbucket-leak-monitor' ) . '</h1>';
	echo '<p>' . esc_html__( 'Find what is costing this site leads and sales. Every finding shows its evidence and a one-line fix.', 'tightbucket-leak-monitor' ) . '</p>';
	// phpcs:disable WordPress.Security.NonceVerification.Recommended -- display-only flags set by our own redirects.
	if ( isset( $_GET['tblm_error'] ) ) {
		echo '<div class="notice notice-error"><p>' . esc_html( sanitize_text_field( wp_unslash( $_GET['tblm_error'] ) ) ) . '</p></div>';
	} elseif ( get_option( TBLM_ERR ) ) {
		/* translators: %s: error message from the last (possibly scheduled) check */
		echo '<div class="notice notice-warning"><p>' . esc_html( sprintf( __( 'The last check failed: %s', 'tightbucket-leak-monitor' ), (string) get_option( TBLM_ERR ) ) ) . '</p></div>';
	}
	if ( isset( $_GET['tblm_saved'] ) ) {
		echo '<div class="notice notice-success is-dismissible"><p>' . esc_html__( 'Settings saved.', 'tightbucket-leak-monitor' ) . '</p></div>';
	}
	// phpcs:enable
	if ( is_array( $last ) && isset( $last['score'] ) ) {
		echo '<div class="card" style="max-width:760px">';
		tblm_score_card( $last );
		if ( ! empty( $last['summary'] ) ) {
			echo '<p>' . esc_html( $last['summary'] ) . '</p>';
		}
		$leaks = array_filter(
			isset( $last['findings'] ) && is_array( $last['findings'] ) ? $last['findings'] : array(),
			function ( $f ) {
				return is_array( $f ) && empty( $f['pass'] );
			}
		);
		if ( $leaks ) {
			echo '<h2>' . esc_html__( 'Leaks to plug, in order', 'tightbucket-leak-monitor' ) . '</h2><ol>';
			foreach ( array_slice( $leaks, 0, 5 ) as $f ) {
				echo '<li style="margin-bottom:10px"><strong>' . esc_html( $f['title'] ?? '' ) . '</strong> <span style="color:#5B6778">' . esc_html( $f['metric'] ?? '' ) . '</span><br>' . esc_html( $f['fix'] ?? '' ) . '</li>';
			}
			echo '</ol>';
		}
		echo '<p>';
		if ( ! empty( $last['url'] ) ) {
			echo '<a class="button" target="_blank" rel="noopener" href="' . esc_url( $last['url'] ) . '">' . esc_html__( 'Full report with evidence', 'tightbucket-leak-monitor' ) . '</a> ';
		}
		if ( ! empty( $last['checked_at'] ) ) {
			/* translators: %s: human-readable time difference, e.g. "2 days" */
			echo '<span style="color:#5B6778;margin-left:8px">' . esc_html( sprintf( __( 'Checked %s ago', 'tightbucket-leak-monitor' ), human_time_diff( (int) $last['checked_at'] ) ) ) . '</span>';
		}
		echo '</p></div>';
	}
	echo '<form method="post" action="' . esc_url( admin_url( 'admin-post.php' ) ) . '">';
	wp_nonce_field( 'tblm_run' );
	echo '<input type="hidden" name="action" value="tblm_run"><p><button class="button button-primary">' . esc_html( is_array( $last ) ? __( 'Check again now', 'tightbucket-leak-monitor' ) : __( 'Run my free audit', 'tightbucket-leak-monitor' ) ) . '</button> <span style="color:#5B6778">' . esc_html__( 'Takes about 20 seconds.', 'tightbucket-leak-monitor' ) . '</span></p></form>';

	echo '<h2>' . esc_html__( 'Settings', 'tightbucket-leak-monitor' ) . '</h2><form method="post" action="' . esc_url( admin_url( 'admin-post.php' ) ) . '">';
	wp_nonce_field( 'tblm_save' );
	echo '<input type="hidden" name="action" value="tblm_save"><table class="form-table" role="presentation">';
	echo '<tr><th scope="row"><label for="tblm_module">' . esc_html__( 'Audit type', 'tightbucket-leak-monitor' ) . '</label></th><td><select id="tblm_module" name="module">';
	foreach ( tblm_modules() as $k => $v ) {
		echo '<option value="' . esc_attr( $k ) . '"' . selected( $s['module'], $k, false ) . '>' . esc_html( $v ) . '</option>';
	}
	echo '</select></td></tr>';
	echo '<tr><th scope="row"><label for="tblm_key">' . esc_html__( 'API key (optional)', 'tightbucket-leak-monitor' ) . '</label></th><td><input id="tblm_key" class="regular-text" name="api_key" autocomplete="off" value="' . esc_attr( $s['api_key'] ) . '" placeholder="tb_…"><p class="description">' . esc_html__( 'From a paid TightBucket plan: higher limits and report history. Every feature in this plugin works without it.', 'tightbucket-leak-monitor' ) . '</p></td></tr>';
	echo '<tr><th scope="row">' . esc_html__( 'Weekly re-check', 'tightbucket-leak-monitor' ) . '</th><td><label><input type="checkbox" name="weekly" value="1"' . checked( $s['weekly'], 1, false ) . '> ' . esc_html__( 'Re-check weekly and show changes on the dashboard', 'tightbucket-leak-monitor' ) . '</label></td></tr>';
	echo '</table><p><button class="button">' . esc_html__( 'Save settings', 'tightbucket-leak-monitor' ) . '</button></p></form></div>';
}

// ---- Dashboard widget ----
add_action(
	'wp_dashboard_setup',
	function () {
		if ( ! current_user_can( 'manage_options' ) ) {
			return;
		}
		wp_add_dashboard_widget(
			'tblm_widget',
			__( 'TightBucket: Bucket Score', 'tightbucket-leak-monitor' ),
			function () {
				$last = get_option( TBLM_LAST );
				if ( ! is_array( $last ) || ! isset( $last['score'] ) ) {
					echo '<p>' . esc_html__( 'See what is costing this site leads and sales.', 'tightbucket-leak-monitor' ) . '</p><p><a class="button button-primary" href="' . esc_url( admin_url( 'tools.php?page=' . TBLM_PAGE ) ) . '">' . esc_html__( 'Run your free audit', 'tightbucket-leak-monitor' ) . '</a></p>';
					return;
				}
				tblm_score_card( $last, true );
				echo '<p>' . ( ! empty( $last['url'] ) ? '<a target="_blank" rel="noopener" href="' . esc_url( $last['url'] ) . '">' . esc_html__( 'View report', 'tightbucket-leak-monitor' ) . '</a> · ' : '' ) . '<a href="' . esc_url( admin_url( 'tools.php?page=' . TBLM_PAGE ) ) . '">' . esc_html__( 'Details', 'tightbucket-leak-monitor' ) . '</a></p>';
			}
		);
	}
);

// ---- Weekly re-check (WP-Cron) ----
register_activation_hook(
	__FILE__,
	function () {
		if ( ! wp_next_scheduled( 'tblm_weekly' ) ) {
			wp_schedule_event( time() + DAY_IN_SECONDS, 'weekly', 'tblm_weekly' );
		}
	}
);
register_deactivation_hook(
	__FILE__,
	function () {
		wp_clear_scheduled_hook( 'tblm_weekly' );
	}
);
add_action(
	'tblm_weekly',
	function () {
		$s = tblm_settings();
		if ( ! empty( $s['weekly'] ) ) {
			tblm_run_audit();
		}
	}
);
